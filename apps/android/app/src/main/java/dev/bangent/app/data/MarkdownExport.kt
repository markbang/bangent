package dev.bangent.app.data

import java.text.Normalizer
import java.util.Locale

private val WindowsReservedNames = setOf(
    "con", "prn", "aux", "nul",
    "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8", "com9",
    "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
)

private const val MAX_SLUG_LENGTH = 80
private const val MAX_TOOL_TARGET_LENGTH = 120

private val PrivateKeyRegex =
    Regex("""-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----""")
private val CookieHeaderRegex =
    Regex("""\b((?:set-)?cookie\s*:\s*)([^\r\n]+)""", RegexOption.IGNORE_CASE)
private val BangentCookieRegex =
    Regex("""\b(bangent_(?:session|csrf)\s*=\s*)([^\s;,"'`]+)""", RegexOption.IGNORE_CASE)
private val AuthHeaderRegex =
    Regex("""\b(authorization\s*:\s*)(?:bearer|basic)\s+[^\s,"'`]+""", RegexOption.IGNORE_CASE)
private val BearerTokenRegex =
    Regex("""\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}\b""")
private val JsonSecretRegex = Regex(
    """("(?:api[_-]?key|access[_-]?token|auth[_-]?token|refresh[_-]?token|session[_-]?token|sandbox[_-]?token|agent[_-]?token|secret(?:[_-]?key)?|client[_-]?secret|private[_-]?key|password|cookie|csrf[_-]?token|authorization)"\s*:\s*")([^"\r\n]+)(")""",
    RegexOption.IGNORE_CASE,
)
private val EnvSecretRegex = Regex(
    """\b([A-Z0-9_]*(?:API_KEY|ACCESS_TOKEN|AUTH_TOKEN|REFRESH_TOKEN|SANDBOX_TOKEN|AGENT_TOKEN|CSRF_TOKEN|SECRET_KEY|CLIENT_SECRET|PRIVATE_KEY|PASSWORD)\s*[:=]\s*['"]?)([^\s'",;\r\n]+)(['"]?)""",
    RegexOption.IGNORE_CASE,
)
private val KnownTokenRegex = Regex(
    """\b(?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{20,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b""",
)
private val InternalUrlRegex = Regex(
    """\bhttps?://(?:[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:internal|local|localhost|lan|svc(?:\.cluster\.local)?)|localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|agent|sandbox|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})(?::\d+)?(?=[/?#]|$|[\s)"'`<>])(?:/[^\s)"'`<>]*)?""",
    RegexOption.IGNORE_CASE,
)
private val UnixPathRegex =
    Regex("""(^|[\s"'`(\[=:,])(/(?:home|Users|root|workspace|data|var|etc|tmp|private/tmp|opt|srv|proc|sys)(?:/[^\s"'`)\],;<>]*)?)""")
private val WindowsPathRegex = Regex(
    """(^|[\s"'`(\[=:,])([A-Za-z]:\\(?:Users|Windows|Program Files|tmp|workspace|data)(?:\\[^\s"'`)\],;<>]*)?)""",
    RegexOption.IGNORE_CASE,
)
private val BacktickRunRegex = Regex("`+")
private val FenceOpenRegex = Regex("""^ {0,3}(`{3,}|~{3,})([^\n]*)$""")
private val FenceCloseRegex = Regex("""^ {0,3}(`{3,}|~{3,})[ \t]*$""")
private val NonSlugCharsRegex = Regex("""[^\p{L}\p{N}]+""")
private val LeadingHeadingHashesRegex = Regex("""^#+\s*""")
private val LineBreaksRegex = Regex("""[\r\n]+""")

/**
 * Localized labels for clean Markdown export, decoupled from Android resources
 * so the formatter stays pure JVM and directly unit-testable.
 */
data class MarkdownExportLabels(
    val untitled: String = "Untitled chat",
    val you: String = "You",
    val assistant: String = "Assistant",
    val tools: String = "Tools",
    val command: String = "Command",
    val statusDone: String = "done",
    val statusFailed: String = "failed",
    val statusRunning: String = "running",
    val imagesOne: String = "1 image attached",
    val imagesMany: (Int) -> String = { count -> "$count images attached" },
    val cancelled: String = "Cancelled",
    val exitCode: (Int) -> String = { code -> "Exit $code" },
    val summaryCompacted: String = "Earlier messages compacted",
    val summaryBranch: String = "Branched from an earlier message",
    val noteStopped: String = "Stopped",
    val noteError: String = "Error",
)

/**
 * Redacts credentials, tokens, cookies, internal service/LAN URLs, and host/container filesystem paths
 * so exported Markdown never leaks secrets or server/host internals.
 */
fun sanitizeMarkdownText(text: String): String = text
    .replace(PrivateKeyRegex, "[redacted-private-key]")
    .replace(CookieHeaderRegex, "$1[redacted]")
    .replace(BangentCookieRegex, "$1[redacted]")
    .replace(AuthHeaderRegex, "$1[redacted]")
    .replace(BearerTokenRegex, "$1 [redacted]")
    .replace(JsonSecretRegex, "$1[redacted]$3")
    .replace(EnvSecretRegex, "$1[redacted]$3")
    .replace(KnownTokenRegex, "[redacted]")
    .replace(InternalUrlRegex, "[redacted-url]")
    .replace(UnixPathRegex, "$1[redacted-path]")
    .replace(WindowsPathRegex, "$1[redacted-path]")

private fun longestBacktickRun(text: String): Int {
    var longest = 0
    for (match in BacktickRunRegex.findAll(text)) {
        val length = match.value.length
        if (length > longest) longest = length
    }
    return longest
}

/** Wraps [code] in a Markdown fenced code block whose backtick fence is strictly longer than any run in [code]. */
fun fenceCode(code: String, info: String = ""): String {
    val normalized = code.replace("\r\n", "\n").replace('\r', '\n')
    val body = if (normalized.endsWith('\n')) normalized.dropLast(1) else normalized
    val fence = "`".repeat(maxOf(3, longestBacktickRun(body) + 1))
    val safeInfo = info.replace("`", "").replace("\r", "").replace("\n", "").trim()
    return if (body.isEmpty()) {
        "$fence$safeInfo\n$fence"
    } else {
        "$fence$safeInfo\n$body\n$fence"
    }
}

private fun inlineCode(value: String): String {
    val singleLine = LineBreaksRegex.replace(value, " ").trim()
    val ticks = "`".repeat(longestBacktickRun(singleLine) + 1)
    val needsPadding = singleLine.startsWith('`') ||
        singleLine.endsWith('`') ||
        singleLine.startsWith(' ') ||
        singleLine.endsWith(' ')
    return if (needsPadding) "$ticks $singleLine $ticks" else "$ticks$singleLine$ticks"
}

private data class OpenFence(val char: Char, val length: Int)

/**
 * Ensures any fenced code block opened inside a message is properly closed before the next turn heading,
 * while preserving valid nested fences (e.g. triple backticks inside a 4-backtick block).
 */
fun closeUnclosedFence(text: String): String {
    val normalized = text.replace("\r\n", "\n").replace('\r', '\n')
    var open: OpenFence? = null
    for (line in normalized.split('\n')) {
        val current = open
        if (current == null) {
            val opening = FenceOpenRegex.matchEntire(line) ?: continue
            val marker = opening.groupValues[1]
            val info = opening.groupValues[2]
            val ch = if (marker[0] == '~') '~' else '`'
            if (ch == '`' && info.contains('`')) continue
            open = OpenFence(ch, marker.length)
        } else {
            val closing = FenceCloseRegex.matchEntire(line)
            if (closing != null) {
                val marker = closing.groupValues[1]
                if (marker[0] == current.char && marker.length >= current.length) {
                    open = null
                }
            }
        }
    }
    val unclosed = open ?: return normalized
    val suffix = unclosed.char.toString().repeat(unclosed.length)
    return if (normalized.endsWith('\n')) "$normalized$suffix" else "$normalized\n$suffix"
}

private fun sanitizeSingleLine(value: String): String =
    LeadingHeadingHashesRegex.replace(LineBreaksRegex.replace(sanitizeMarkdownText(value), " "), "").trim()

/** Builds a safe `<slug>.md` filename from a session title, keeping Unicode letters/digits and falling back when empty. */
fun exportMarkdownFilename(title: String?, fallback: String = "conversation"): String {
    val raw = sanitizeSingleLine(title.orEmpty()).replace(Regex("""\.md$""", RegexOption.IGNORE_CASE), "")
    val normalized = Normalizer.normalize(raw, Normalizer.Form.NFKC).lowercase(Locale.ROOT)
    val slug = NonSlugCharsRegex.replace(normalized, "-")
        .trim('-')
        .take(MAX_SLUG_LENGTH)
        .let { if (it.lastOrNull()?.isHighSurrogate() == true) it.dropLast(1) else it }
        .trimEnd('-')
    if (slug.isEmpty() || slug in WindowsReservedNames) {
        return "$fallback.md"
    }
    return "$slug.md"
}

private fun toolStatusLabel(status: StepStatus, labels: MarkdownExportLabels): String = when (status) {
    StepStatus.Done -> labels.statusDone
    StepStatus.Failed -> labels.statusFailed
    StepStatus.Running, StepStatus.Streaming -> labels.statusRunning
}

private fun formatToolBullet(step: ToolStep, labels: MarkdownExportLabels): String {
    val name = inlineCode(sanitizeSingleLine(step.name).ifEmpty { "tool" })
    val safeTarget = step.target?.let { sanitizeSingleLine(it) }?.takeIf { it.isNotEmpty() }
    val target = if (safeTarget != null) {
        val clipped = if (safeTarget.length > MAX_TOOL_TARGET_LENGTH) {
            safeTarget.take(MAX_TOOL_TARGET_LENGTH - 1) + "…"
        } else {
            safeTarget
        }
        " ${inlineCode(clipped)}"
    } else {
        ""
    }
    val meta = mutableListOf(toolStatusLabel(step.status, labels))
    diffStats(step.diff)?.let { diff -> meta += "+${diff.added} / -${diff.removed}" }
    step.durationMs?.let { duration -> meta += formatDuration(duration) }
    return "- $name$target (${meta.joinToString(", ")})"
}

/** Formats a loaded [ViewDto] transcript as clean, readable, secret-free Markdown. */
fun formatSessionMarkdown(
    title: String?,
    view: ViewDto,
    base: Long = 0,
    labels: MarkdownExportLabels = MarkdownExportLabels(),
): String = formatSessionMarkdown(
    title = title,
    blocks = Transcript.blocks(view, base),
    labels = labels,
)

/** Formats a list of transcript [Block]s as clean, readable, secret-free Markdown. */
fun formatSessionMarkdown(
    title: String?,
    blocks: List<Block>,
    labels: MarkdownExportLabels = MarkdownExportLabels(),
): String {
    val heading = sanitizeSingleLine(title.orEmpty()).ifEmpty { labels.untitled }
    val sections = mutableListOf("# $heading")
    var currentSpeaker: String? = null

    fun openAssistant() {
        if (currentSpeaker != "assistant") {
            sections += "## ${labels.assistant}"
            currentSpeaker = "assistant"
        }
    }

    for (block in blocks) {
        when (block) {
            is Block.User -> {
                sections += "## ${labels.you}"
                currentSpeaker = "user"
                val body = closeUnclosedFence(sanitizeMarkdownText(block.text)).trim()
                if (body.isNotEmpty()) sections += body
                if (block.images.isNotEmpty()) {
                    val note = if (block.images.size == 1) labels.imagesOne else labels.imagesMany(block.images.size)
                    sections += "_${note}_"
                }
            }

            is Block.Trace -> {
                val tools = block.items.flatMap { item ->
                    when (item) {
                        is TraceItem.Tool -> listOf(item.step)
                        is TraceItem.Deferred -> item.calls
                        else -> emptyList()
                    }
                }
                val intermediates = block.items.mapNotNull { item ->
                    val msg = item as? TraceItem.Message ?: return@mapNotNull null
                    closeUnclosedFence(sanitizeMarkdownText(msg.step.text)).trim().takeIf { it.isNotEmpty() }
                }
                if (tools.isEmpty() && intermediates.isEmpty()) continue
                openAssistant()
                if (tools.isNotEmpty()) {
                    val lines = buildList {
                        add("**${labels.tools}**")
                        tools.forEach { add(formatToolBullet(it, labels)) }
                    }
                    sections += lines.joinToString("\n")
                }
                intermediates.forEach { sections += it }
            }

            is Block.Text -> {
                val body = closeUnclosedFence(sanitizeMarkdownText(block.text)).trim()
                if (body.isEmpty()) continue
                openAssistant()
                sections += body
            }

            is Block.Bash -> {
                currentSpeaker = null
                sections += "## ${labels.command}"
                sections += fenceCode(sanitizeMarkdownText(block.command), "sh")
                val output = sanitizeMarkdownText(block.output).trimEnd()
                if (output.isNotEmpty()) {
                    sections += fenceCode(output)
                }
                when {
                    block.cancelled -> sections += "_${labels.cancelled}_"
                    block.exitCode != null && block.exitCode != 0 -> sections += "_${labels.exitCode(block.exitCode)}_"
                }
            }

            is Block.Summary -> {
                currentSpeaker = null
                val summaryTitle = sanitizeSingleLine(
                    if (block.kind == SummaryKind.Compacted) labels.summaryCompacted else labels.summaryBranch,
                )
                if (summaryTitle.isNotEmpty()) sections += "## $summaryTitle"
                val body = closeUnclosedFence(sanitizeMarkdownText(block.text)).trim()
                if (body.isNotEmpty()) sections += body
            }

            is Block.Note -> {
                val rawNote = when {
                    block.kind == NoteKind.Stopped -> labels.noteStopped
                    block.text.isBlank() && block.kind == NoteKind.Error -> labels.noteError
                    else -> block.text
                }
                val body = sanitizeMarkdownText(rawNote).trim()
                if (body.isEmpty()) continue
                sections += body.split('\n').joinToString("\n") { line ->
                    if (line.isEmpty()) ">" else "> $line"
                }
            }

            is Block.Metrics -> Unit
        }
    }

    return sections.joinToString("\n\n") + "\n"
}
