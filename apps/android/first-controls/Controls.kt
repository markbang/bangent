package dev.bangent.r23

import android.app.Activity
import android.app.Instrumentation
import android.content.ComponentName
import android.content.Intent
import android.os.Bundle
import android.os.Process
import android.os.SystemClock
import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.ViewTreeObserver
import java.net.InetSocketAddress
import java.net.Socket
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import org.json.JSONObject

// No JUnit, rule, result printer, or implicit hierarchy capture on failures.
class Controls : Instrumentation() {
    private lateinit var params: Bundle
    private lateinit var activity: Activity
    private lateinit var fixture: Fixture
    private var loaded: Observation? = null
    private val returns = mapOf(
        "reopen-first" to "H-return-to-submitted-chat",
        "reopen-second" to "H-second-return",
        "reopen-fresh" to "H-new-draft-after-reopen",
    )
    private val startSteps = listOf(
        "connect", "sign-in", "settings", "language", "chats", "language-and-seed", "new", "enter-first",
    )
    private val normal = listOf(
        "S-before-send", "send", "S-running", "S-in-place-reply", "leave",
        "open-seed", "enter-other", "S-other-chat-new-draft", "dismiss", "keyboard-dismissed", "back",
        "restore-seed", "S-other-chat-draft-restored", "return", "S-normal-reply-list", "reopen", "S-normal-reply", "finish",
    )
    private val draft = listOf(
        "D-unsent-first-letter", "dismiss-first", "D-first-keyboard-dismissed", "back-first",
        "D-list-ready", "D-list-after-return",
    )
    private val visibleDraft = listOf("reopen-draft", "D-first-draft-reopened", "back-unsent", "open-seed")
    private val draftTail = listOf(
        "enter-other", "D-existing-chat-new-draft", "dismiss", "keyboard-dismissed", "back",
        "restore-seed", "D-existing-draft-after-reopen", "finish",
    )
    private val interrupted = listOf(
        "I-before-send", "send", "I-request-withheld-before-leave", "leave-interrupted",
        "open-seed", "enter-other", "I-next-chat-draft", "dismiss", "keyboard-dismissed", "back",
        "restore-seed", "I-seed-new-draft-restored", "finish",
    )
    private val held = listOf(
        "H-before-send", "send", "H-both-confirmations-withheld", "leave-held",
        "open-seed", "enter-other", "H-other-chat-new-draft", "dismiss", "keyboard-dismissed", "back",
        "restore-seed", "H-other-chat-draft-restored", "return",
        "H-return-to-submitted-chat-list", "reopen-first", "H-return-to-submitted-chat", "back-again",
        "H-second-return-list", "reopen-second", "H-second-return", "replace", "H-new-draft-after-return",
        "dismiss-fresh", "fresh-keyboard-dismissed", "back-fresh",
        "H-new-draft-after-reopen-list", "reopen-fresh", "H-new-draft-after-reopen", "finish",
    )

    override fun onCreate(arguments: Bundle?) {
        params = arguments ?: Bundle()
        start()
    }

    override fun onException(obj: Any?, e: Throwable?): Boolean {
        finish(Activity.RESULT_CANCELED, Bundle())
        return true
    }

    override fun onStart() {
        val result = try {
            val attempt = checkNotNull(params.getString("attempt"))
            check(attempt.matches(Regex("[a-f0-9]{32}")))
            val port = checkNotNull(params.getString("port")).toInt()
            check(port in 1024..65535 && targetContext.packageName == "dev.bangent.app")
            val main = ComponentName(targetContext.packageName, "dev.bangent.app.MainActivity")
            activity = startActivitySync(Intent.makeMainActivity(main).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            check(activity.componentName == main)
            Socket().use { channel ->
                channel.soTimeout = 60000
                channel.tcpNoDelay = true
                channel.connect(InetSocketAddress("127.0.0.1", port), 5000)
                exchange(channel, attempt)
            }
            Activity.RESULT_OK
        } catch (_: Throwable) {
            Activity.RESULT_CANCELED
        }
        finish(result, Bundle())
    }

    private fun exchange(channel: Socket, attempt: String) {
        val reader = channel.getInputStream().bufferedReader()
        val writer = channel.getOutputStream().bufferedWriter()
        var seq = 0
        fun respond(op: String, sample: Observation? = null) {
            val reply = JSONObject().put("seq", seq).put("op", op).put("pid", Process.myPid())
                .put("time", SystemClock.uptimeMillis()).put("attempt", attempt).put("sample", sample?.report())
            writer.write(reply.toString())
            writer.newLine()
            writer.flush()
            seq++
        }
        fun exchangeStep(op: String): Observation? {
            val message = JSONObject(checkNotNull(reader.readLine()))
            check(message.getString("op") == op && message.getInt("seq") == seq && message.getString("attempt") == attempt)
            return execute(op, message).also { respond(op, it) }
        }
        respond("start")
        for (op in startSteps) exchangeStep(op)
        val steps = when (params.getString("kind")) {
            "D" -> {
                var list: Observation? = null
                for (op in draft) list = exchangeStep(op)
                val open = if (checkNotNull(list).draftRow == "absent") listOf("open-after-absent") else visibleDraft
                open + draftTail
            }
            "I" -> interrupted
            "H" -> held
            "S" -> normal
            else -> error("case")
        }
        for (op in steps) exchangeStep(op)
    }

    private fun execute(op: String, message: JSONObject): Observation? = when (op) {
        "connect" -> {
            val relay = message.getInt("relay")
            val language = message.getString("language")
            val seed = message.getString("seed")
            check(relay in 1024..65535 && language in listOf("en", "zh") && seed.matches(Regex("Harbor[a-f0-9]{6}")))
            fixture = Fixture(language == "zh", seed, UUID.fromString(message.getString("seedId")).toString())
            submit(false, "http://127.0.0.1:$relay", null)
            null
        }
        "sign-in" -> {
            submit(true, message.getString("email"), message.getString("password"))
            null
        }
        "settings", "language", "chats", "language-and-seed", "new", "open-seed", "restore-seed", "S-normal-reply-list", "reopen",
        "H-return-to-submitted-chat-list", "H-second-return-list", "H-new-draft-after-reopen-list" -> perform { navigation(op) }
        "D-list-ready", "reopen-draft", "open-after-absent" -> perform { draftList(op) }
        "D-list-after-return" -> stable(settleMs = 250) { draftList(op) }
        in returns -> reopen(op, returns.getValue(op))
        in returns.values -> checkNotNull(loaded).also { loaded = null }
        "enter-first", "enter-other", "replace" -> {
            if (op == "enter-first") {
                fixture.newId = UUID.fromString(message.getString("id")).toString()
                check(fixture.newId != fixture.seedId)
            }
            val touch = perform { focus(op) }
            await { enter(op) }
            touch
        }
        "S-in-place-reply", "S-normal-reply", "S-other-chat-draft-restored", "H-other-chat-draft-restored",
        "D-existing-draft-after-reopen", "I-seed-new-draft-restored" ->
            await { chat(op).also { if (it.reply != true) throw NotReady() } }
        "dismiss", "dismiss-fresh", "dismiss-first" -> perform { chat(op) }.also { sendKeyDownUpSync(KeyEvent.KEYCODE_BACK) }
        "finish" -> null
        else -> perform { chat(op) }
    }

    private fun submit(login: Boolean, value: String, password: String?) {
        val target = stable { fillTarget(login) }
        ui { fill(login, value, password, target) }
        perform { submit(login) }
    }

    private fun <T> ui(block: Probe.() -> T): T {
        var answer: Result<T>? = null
        runOnMainSync { answer = runCatching { Probe(activity, fixture).block() } }
        return checkNotNull(answer).getOrThrow()
    }

    private fun <T> await(block: Probe.() -> T): T {
        val deadline = SystemClock.uptimeMillis() + 12000
        while (SystemClock.uptimeMillis() < deadline) {
            try {
                return ui(block)
            } catch (_: NotReady) {
                SystemClock.sleep(40)
            }
        }
        throw NotReady()
    }

    private fun stable(settleMs: Long = 0, block: Probe.() -> Observation): Observation {
        var previous: Observation? = null
        var since = 0L
        return await {
            val next = try { block() } catch (e: NotReady) { previous = null; throw e }
            if (previous != next) {
                previous = next
                since = SystemClock.uptimeMillis()
                throw NotReady()
            }
            if (SystemClock.uptimeMillis() - since < settleMs) throw NotReady()
            next
        }
    }

    // Arm before the tap. A loaded page gets exactly one inspection, including on failure.
    private fun reopen(action: String, reply: String): Observation {
        check(loaded == null)
        val row = stable { navigation(action) }
        val first = CompletableFuture<Observation>()
        val latch = ViewTreeObserver.OnPreDrawListener {
            if (!first.isDone) {
                try {
                    Probe(activity, fixture).firstLoaded(reply)?.let { first.complete(it) }
                } catch (_: Throwable) {
                    first.completeExceptionally(NotReady())
                }
            }
            true
        }
        runOnMainSync { activity.window.decorView.viewTreeObserver.addOnPreDrawListener(latch) }
        try {
            touch(row)
            loaded = first.get(12, TimeUnit.SECONDS)
            return row
        } finally {
            runOnMainSync { activity.window.decorView.viewTreeObserver.removeOnPreDrawListener(latch) }
        }
    }

    private fun perform(block: Probe.() -> Observation): Observation = touch(stable(block = block))

    private fun touch(sample: Observation): Observation {
        val hit = sample.boxes["touch"] ?: return sample
        val down = SystemClock.uptimeMillis()
        fun inject(action: Int) {
            val event = MotionEvent.obtain(down, SystemClock.uptimeMillis(), action, hit.x, hit.y, 0)
            try {
                event.source = InputDevice.SOURCE_TOUCHSCREEN
                sendPointerSync(event)
            } finally {
                event.recycle()
            }
        }
        inject(MotionEvent.ACTION_DOWN)
        SystemClock.sleep(32)
        inject(MotionEvent.ACTION_UP)
        return sample
    }
}
