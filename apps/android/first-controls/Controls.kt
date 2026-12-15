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
import java.net.InetSocketAddress
import java.net.Socket
import java.util.UUID
import org.json.JSONObject

// No JUnit, rule, result printer, or implicit hierarchy capture on failures.
class Controls : Instrumentation() {
    private lateinit var params: Bundle
    private lateinit var activity: Activity
    private lateinit var fixture: Fixture
    private val steps = listOf(
        "connect", "sign-in", "settings", "language", "chats", "language-and-seed",
        "new", "enter-first", "S-before-send", "send", "S-running", "S-in-place-reply", "leave",
        "open-seed", "enter-other", "S-other-chat-new-draft", "dismiss", "keyboard-dismissed", "back",
        "restore-seed", "S-other-chat-draft-restored", "return", "S-normal-reply-list", "reopen", "S-normal-reply", "finish",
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
        respond("start")
        for (op in steps) {
            var retry = 0
            do {
                val key = if (retry == 0) op else "$op-retry-$retry"
                val message = JSONObject(checkNotNull(reader.readLine()))
                check(message.getString("op") == key && message.getInt("seq") == seq && message.getString("attempt") == attempt)
                val sample = execute(op, message)
                respond(key, sample)
                if (op != "S-in-place-reply" && op != "S-normal-reply") break
                if (sample?.reply == true) break
                check(++retry < 3)
            } while (true)
        }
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
        "settings", "language", "chats", "language-and-seed", "new", "open-seed", "restore-seed", "S-normal-reply-list", "reopen" ->
            perform { navigation(op) }
        "enter-first", "enter-other" -> {
            val first = op == "enter-first"
            if (first) {
                fixture.newId = UUID.fromString(message.getString("id")).toString()
                check(fixture.newId != fixture.seedId)
            }
            val touch = perform { focus(first) }
            await { enter(first) }
            touch
        }
        "dismiss" -> perform { chat(op) }.also { sendKeyDownUpSync(KeyEvent.KEYCODE_BACK) }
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

    private fun stable(block: Probe.() -> Observation): Observation {
        var previous: Observation? = null
        var loaded: Observation? = null
        return await {
            val next = try { block() } catch (e: NotReady) { previous = null; throw e }
            val last = previous
            previous = next
            // A transition gap cannot erase an earlier loaded reply with a different editor.
            loaded?.let { check(next.reply == true && next.draft == it.draft && next.stop == it.stop) }
            if (next.reply == true) loaded = next
            if (last != next) throw NotReady()
            next
        }
    }

    private fun perform(block: Probe.() -> Observation): Observation {
        val sample = stable(block)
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
