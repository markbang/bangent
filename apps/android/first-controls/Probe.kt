@file:OptIn(androidx.compose.ui.InternalComposeUiApi::class, androidx.compose.ui.ExperimentalComposeUiApi::class)

package dev.bangent.r23

import android.app.Activity
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.inspector.WindowInspector
import androidx.compose.ui.platform.ViewRootForTest
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.text.AnnotatedString
import kotlin.math.roundToInt
import org.json.JSONArray
import org.json.JSONObject

internal const val FIRST = "FirstLetter23"
internal const val OTHER = "NextDraft23"
internal const val FRESH = "ReturnDraft23"
internal class NotReady : Exception()
private fun ready(ok: Boolean) { if (!ok) throw NotReady() }
private typealias Node = SemanticsNode

private fun View.composeRoots(): Sequence<ViewRootForTest> = sequence {
    if (this@composeRoots is ViewRootForTest) {
        yield(this@composeRoots)
    } else if (this@composeRoots is ViewGroup) {
        for (i in 0 until childCount) yieldAll(getChildAt(i).composeRoots())
    }
}

private fun Node.editable() = SemanticsActions.SetText in config
private fun Node.password() = SemanticsProperties.Password in config
private fun Node.description(label: String) = config.getOrNull(SemanticsProperties.ContentDescription)?.contains(label) == true
private fun Node.label(text: String) = !editable() && !password() &&
    config.getOrNull(SemanticsProperties.Text)?.singleOrNull()?.text == text
private fun Node.tag(name: String) = config.getOrNull(SemanticsProperties.TestTag) == name
private fun Node.action(): Node = generateSequence(this) { it.parent }.firstOrNull { SemanticsActions.OnClick in it.config }
    ?: throw NotReady()

// Walk unmerged selectors on the UI thread. Never flatten nodes, merge form subtrees or render matcher failures.
private fun Node.visit(match: (Node) -> Unit) {
    if (!layoutInfo.isPlaced || !layoutInfo.isAttached || SemanticsProperties.HideFromAccessibility in config) return
    if (config.getOrNull(SemanticsActions.OnClick)?.label in listOf("Accounts", "账号")) return
    match(this)
    if (!editable() && !password()) for (child in children) child.visit(match)
}

private fun Node.find(match: (Node) -> Boolean): Node? {
    var found: Node? = null
    visit { if (match(it)) { ready(found == null); found = it } }
    return found
}
private fun Node.one(match: (Node) -> Boolean) = find(match) ?: throw NotReady()

internal data class Box(val l: Int, val t: Int, val r: Int, val b: Int) {
    val x get() = (l + r) / 2f
    val y get() = (t + b) / 2f
    fun report() = JSONArray(listOf(l, t, r, b))
}

internal data class Observation(
    val width: Int,
    val height: Int,
    val ime: Boolean,
    val boxes: MutableMap<String, Box> = linkedMapOf(),
    var draft: String? = null,
    var reply: Boolean? = null,
    var stop: Boolean? = null,
    var row: String? = null,
    var draftRow: String? = null,
    var language: String? = null,
    var creating: Boolean? = null,
    var stopped: Boolean? = null,
) {
    fun report(): JSONObject {
        val bounds = JSONObject()
        for ((key, box) in boxes) bounds.put(key, box.report())
        return JSONObject().put("width", width).put("height", height).put("ime", ime).put("boxes", bounds)
            .put("draft", draft).put("reply", reply).put("stop", stop).put("row", row).put("language", language)
            .put("draftRow", draftRow).put("creating", creating).put("stopped", stopped)
    }
}

internal data class Fixture(val zh: Boolean, val seed: String, val seedId: String, var newId: String = "")

internal class Probe(activity: Activity, private val fixture: Fixture) {
    private val decor = activity.window.decorView
    private val root: Node
    private val left: Int
    private val top: Int
    private val result: Observation

    init {
        ready(!activity.isFinishing && !activity.isDestroyed && activity.hasWindowFocus() && decor.isShown)
        ready(WindowInspector.getGlobalWindowViews().filter { it.isAttachedToWindow && it.isShown }.singleOrNull() === decor)
        val compose = decor.composeRoots().singleOrNull() ?: throw NotReady()
        ready(compose.view.isShown && compose.view.alpha > 0f && !compose.view.isLayoutRequested)
        root = compose.semanticsOwner.unmergedRootSemanticsNode
        val insets = decor.rootWindowInsets ?: throw NotReady()
        val safe = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.ime() or WindowInsets.Type.displayCutout())
        left = safe.left
        top = safe.top
        result = Observation(decor.width - safe.right, decor.height - safe.bottom, insets.isVisible(WindowInsets.Type.ime()))
    }

    private fun loc(en: String, zh: String) = if (fixture.zh) zh else en
    private fun visible(n: Node): Box {
        val b = n.boundsInWindow
        val box = Box(b.left.roundToInt(), b.top.roundToInt(), b.right.roundToInt(), b.bottom.roundToInt())
        ready(box.l >= left && box.t >= top && box.l < box.r && box.t < box.b && box.r <= result.width && box.b <= result.height)
        return box
    }
    private fun mark(key: String, n: Node) { result.boxes[key] = visible(n) }
    private fun enabled(n: Node): Node {
        ready(SemanticsProperties.Disabled !in n.config)
        visible(n)
        return n
    }
    private fun tap(n: Node): Observation {
        mark("touch", enabled(n.action()))
        return result
    }
    private fun formTitle() = root.find {
        it.label("Welcome back") || it.label("欢迎回来") || it.label("Your agent, your server") || it.label("你的智能体，你的服务器") ||
            it.label("Create your account") || it.label("创建你的账号") || it.label("Add account") || it.label("添加账号")
    }
    private fun noForm() {
        ready(formTitle() == null && root.find { it.password() } == null)
    }
    private fun fields(): Int {
        var count = 0
        root.visit { if (it.editable()) count++ }
        return count
    }
    private fun listTag() = root.find { it.tag("sessions_list") }
    private fun back() = root.find { it.description("Back") || it.description("返回") }
    private fun settings() = root.find { it.label("Sign out") || it.label("退出登录") }
    private fun composerLabel() = loc("Message Bangent…", "给 Bangent 发消息…")
    private fun composer() = root.one { it.description(composerLabel()) }
    private fun input(n: Node, text: String) {
        val set = enabled(n).config.getOrNull(SemanticsActions.SetText)?.action ?: throw NotReady()
        check(set(AnnotatedString(text)))
    }

    private fun auth(login: Boolean) {
        val title = formTitle() ?: throw NotReady()
        ready(if (login) title.label("Welcome back") || title.label("欢迎回来")
              else title.label("Your agent, your server") || title.label("你的智能体，你的服务器"))
        ready(fields() == (if (login) 2 else 1) && listTag() == null && back() == null && settings() == null)
        ready(root.find { it.tag("chat_thread") } == null)
        visible(title)
    }
    fun fillTarget(login: Boolean): Observation {
        auth(login)
        mark("first", enabled(root.one { it.editable() && !it.password() }))
        if (login) mark("second", enabled(root.one { it.editable() && it.password() }))
        return result
    }
    fun fill(login: Boolean, value: String, password: String?, bound: Observation) {
        check(fillTarget(login) == bound)
        val first = root.one { it.editable() && !it.password() }
        val second = if (login) root.one { it.editable() && it.password() } else null
        if (second != null) ready(visible(second).t > visible(first).t)
        input(first, value)
        if (second != null) input(second, checkNotNull(password))
    }
    fun submit(login: Boolean): Observation {
        auth(login)
        return tap(root.one { if (login) it.label("Sign in") || it.label("登录") else it.label("Connect") || it.label("连接") })
    }

    private fun listing(seed: Boolean, localized: Boolean = true, pending: Boolean = false): Node {
        noForm()
        ready(back() == null && settings() == null && fields() == 1)
        val list = listTag() ?: throw NotReady()
        mark("list", list)
        val create = root.one { if (localized) it.label(loc("New chat", "新对话")) else it.label("New chat") || it.label("新对话") }
        val action = create.action()
        if (pending) {
            ready(!result.ime && SemanticsProperties.Disabled in action.config)
            result.creating = true
        } else enabled(action)
        mark("new", action)
        val target = if (seed) fixture.seedId else fixture.newId
        ready(target.isNotEmpty())
        val title = if (seed) fixture.seed else FIRST
        val row = list.one { it.tag("session_row_$target") }
        val label = list.one { it.label(title) }
        ready(row.one { it.label(title) }.id == label.id)
        mark("row", enabled(label.action()))
        mark("marker", label)
        result.row = target
        if (localized) result.language = if (fixture.zh) "zh" else "en"
        return label
    }
    // A seed alone is not negative evidence until the entire unfiltered collection fits on screen.
    fun draftList(op: String): Observation {
        val seed = listing(seed = true)
        val list = listTag() ?: throw NotReady()
        ready(!result.ime && fixture.newId.isNotEmpty())
        mark("scope", enabled(root.one { it.label(loc("All projects", "所有项目")) }.action()))
        val search = enabled(root.one { it.editable() && !it.password() })
        mark("search", search)
        // The normal walk stops at editors. Inspect only the list search decoration, never its value.
        ready(search.children.none { child -> child.find { it.description(loc("Close", "关闭")) } != null })
        ready(root.find {
            it.description(loc("Close", "关闭")) || it.tag("sessions_pull_refresh_indicator") ||
                it.tag("sessions_archived_toggle") || it.label(loc("Load more", "加载更多")) ||
                it.description(loc("Working…", "正在工作…")) || it.label(loc("Reconnecting…", "正在重新连接…"))
        } == null)
        val scroll = list.config.getOrNull(SemanticsProperties.VerticalScrollAxisRange) ?: throw NotReady()
        ready(scroll.value() == 0f && scroll.maxValue() == 0f)
        list.visit { node ->
            val tag = node.config.getOrNull(SemanticsProperties.TestTag)
            if (tag != null && tag.startsWith("session_row_")) {
                check(tag == "session_row_${fixture.seedId}" || tag == "session_row_${fixture.newId}")
            }
        }
        val row = list.find { it.tag("session_row_${fixture.newId}") }
        val marker = list.find { it.label("Untitled") }
        if (row == null) {
            ready(marker == null && op != "reopen-draft")
            result.draftRow = "absent"
            return if (op == "open-after-absent") tap(seed) else result
        }
        ready(op != "open-after-absent")
        val label = row.one { it.label("Untitled") }
        ready(label.id == marker?.id)
        mark("target", enabled(label.action()))
        mark("targetMarker", label)
        result.draftRow = fixture.newId
        return if (op == "reopen-draft") tap(label) else result
    }

    fun pendingList(open: Boolean = false): Observation {
        val seed = listing(seed = true, pending = true)
        return if (open) tap(seed) else result
    }

    // Inspect the actual top page, never wait for a predicted navigation outcome.
    fun createPage(op: String): Observation {
        noForm()
        ready(!result.ime)
        val pop = op == "late-back" || op == "cb-back"
        if (listTag() != null) {
            ready(!pop)
            listing(seed = true)
            return result
        }
        val empty = root.find { it.label(loc("Say hello", "打个招呼")) } != null
        if (empty) {
            chat("created-empty")
            ready(root.find { it.label(fixture.seed) || it.label("ack: ${fixture.seed}") } == null)
        } else {
            chat("C-seed-draft-restored")
            ready(result.reply == true && result.stop == false && root.find { it.label("Untitled") } == null)
        }
        return if (pop) tap(back() ?: throw NotReady()) else result
    }

    fun navigation(op: String): Observation {
        when (op) {
            "settings" -> {
                listing(seed = true, localized = false)
                return tap(root.one { it.label("Settings") || it.label("设置") })
            }
            "language", "chats" -> {
                noForm()
                // Extensions has its own input even when below the fold. Never inspect it.
                ready(settings() != null && listTag() == null && back() == null && fields() == 1)
                root.one { it.label("npm package") || it.label("npm 包名") }
                val choice = root.one { it.label(loc("English", "简体中文")) }
                if (op == "language") return tap(choice)
                ready(choice.action().config.getOrNull(SemanticsProperties.Selected) == true)
                return tap(root.one { it.label(loc("Chats", "对话")) })
            }
            "new" -> {
                listing(seed = true)
                return tap(root.one { it.label(loc("New chat", "新对话")) })
            }
            "C-returned-to-list" -> { listing(seed = true); ready(!result.ime) }
            "open-seed", "restore-seed" -> return tap(listing(seed = true))
            "reopen", "reopen-first", "reopen-second", "reopen-fresh" -> return tap(listing(seed = false))
            "language-and-seed", "S-normal-reply-list", "H-return-to-submitted-chat-list", "H-second-return-list",
            "H-new-draft-after-reopen-list" -> listing(seed = op == "language-and-seed")
            else -> error("navigation")
        }
        return result
    }

    private fun detail(): Node {
        noForm()
        ready(listTag() == null && settings() == null && fields() == 1)
        val nav = root.one { it.description(loc("Back", "返回")) }
        mark("back", enabled(nav.action()))
        val field = root.one { it.editable() && !it.password() }
        val named = composer()
        ready(named.id == field.id || named.find { it.id == field.id } != null)
        mark("editor", enabled(field))
        return field
    }
    private fun header(title: String) {
        val head = root.one { it.config.getOrNull(SemanticsActions.OnClick)?.label == loc("View chat details", "查看对话信息") }
        mark("title", head.one { it.label(title) })
    }
    private fun editTarget(op: String): Node {
        val field = detail()
        header(when (op) {
            "enter-first" -> "Untitled"
            "enter-other" -> fixture.seed
            "replace" -> FIRST
            else -> error("edit")
        })
        return field
    }
    fun focus(op: String): Observation {
        mark("touch", editTarget(op))
        return result
    }
    fun enter(op: String) {
        val field = editTarget(op)
        ready(field.config.getOrNull(SemanticsProperties.Focused) == true && result.ime)
        if (op != "replace") ready(field.config.getOrNull(SemanticsProperties.EditableText)?.text == "")
        input(field, when (op) {
            "enter-first" -> FIRST
            "enter-other" -> OTHER
            "replace" -> FRESH
            else -> error("edit")
        })
    }
    fun firstLoaded(op: String): Observation? {
        noForm()
        if (listTag() != null || root.find { it.tag("chat_thread") } == null) return null
        if (root.find { it.label("ack: $FIRST") } == null) return null
        return chat(op).also { ready(it.reply == true) }
    }
    fun chat(op: String): Observation {
        val field = detail()
        val other = op in setOf("S-other-chat-new-draft", "S-other-chat-draft-restored", "H-other-chat-new-draft",
            "H-other-chat-draft-restored", "D-existing-chat-new-draft", "D-existing-draft-after-reopen",
            "I-next-chat-draft", "I-seed-new-draft-restored", "dismiss", "keyboard-dismissed", "back", "return",
            "C-competing-chat-before-create-return", "C-competing-chat-ime-hidden", "C-after-reopen-seed-draft",
            "C-seed-draft-restored")
        val before = op in setOf("S-before-send", "H-before-send", "I-before-send", "send")
        val held = op in setOf("H-both-confirmations-withheld", "leave-held", "I-request-withheld-before-leave", "leave-interrupted")
        val unsent = op in setOf("D-unsent-first-letter", "dismiss-first", "D-first-keyboard-dismissed", "back-first",
            "D-first-draft-reopened", "back-unsent", "created-empty")
        val running = op == "S-running"
        when {
            other -> header(fixture.seed)
            before || held || unsent -> header("Untitled")
            op != "S-in-place-reply" && op != "leave" && !running -> header(FIRST)
        }
        result.draft = when (field.config.getOrNull(SemanticsProperties.EditableText)?.text) {
            null -> throw NotReady()
            "" -> "empty"
            FIRST -> "first"
            OTHER -> "other"
            FRESH -> "fresh"
            else -> "unmatched"
        }
        if (unsent) {
            ready(root.find { it.tag("chat_thread") || it.description(loc("Stop", "停止")) ||
                it.description(loc("Working…", "正在工作…")) } == null)
            mark("empty", root.one { it.label(loc("Say hello", "打个招呼")) })
            if (op == "D-unsent-first-letter" || op == "dismiss-first") ready(result.ime)
            if (op == "D-first-keyboard-dismissed" || op == "back-first") ready(!result.ime)
            return if (op == "back-first" || op == "back-unsent") tap(back() ?: throw NotReady()) else result
        }
        if (held) {
            // No receipt has reached Android. This page still has the empty-state heading, not a transcript.
            ready(root.find { it.tag("chat_thread") || it.description(loc("Stop", "停止")) ||
                it.description(loc("Send", "发送")) || it.label("ack: $FIRST") } == null)
            mark("empty", root.one { it.label(loc("Say hello", "打个招呼")) })
            mark("sending", root.one { it.description(loc("Working…", "正在工作…")) })
            return if (op == "leave-held" || op == "leave-interrupted") tap(back() ?: throw NotReady()) else result
        }
        if (before) {
            val send = enabled(root.one { it.description(loc("Send", "发送")) }.action())
            mark("send", send)
            if (op == "send") {
                ready(result.draft == "first")
                return tap(send)
            }
            return result
        }
        val thread = root.one { it.tag("chat_thread") }
        mark("thread", thread)
        val stop = root.find { it.description(loc("Stop", "停止")) }
        result.stop = stop != null
        if (stop != null) mark("stop", enabled(stop.action()))
        if (running) {
            ready(stop != null)
            val status = root.one { it.config.getOrNull(SemanticsActions.OnClick)?.label == loc("View chat details", "查看对话信息") }
                .one { it.label(loc("Running", "运行中")) }
            mark("running", status)
        }
        val marker = if (other) fixture.seed else FIRST
        val answer = root.find { it.label("ack: $marker") }
        result.reply = answer != null
        if (answer != null) {
            ready(thread.one { it.label("ack: $marker") }.id == answer.id)
            mark("reply", answer)
            mark("user", thread.one { it.label(marker) })
            mark("copy", enabled(thread.one { it.description(loc("Copy prompt", "复制提示词")) }.action()))
        }
        return when (op) {
            "back", "return", "leave", "back-again", "back-fresh" -> tap(back() ?: throw NotReady())
            "dismiss", "dismiss-fresh" -> { ready(result.ime); result }
            "keyboard-dismissed", "fresh-keyboard-dismissed" -> { ready(!result.ime); result }
            else -> result
        }
    }
}
