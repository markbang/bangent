package dev.bangent.app.data

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull
import java.util.Locale

enum class StepStatus { Streaming, Running, Done, Failed }

/** What a tool call produced, whether inline in the transcript or fetched when expanded. */
data class ToolOutput(
    val text: String? = null,
    val diff: String? = null,
)

fun toolOutput(answer: ToolResultAnswer): ToolOutput = ToolOutput(
    text = toolResultText(answer.content).takeIf { it.isNotEmpty() },
    diff = toolResultDiff(answer.details),
)

data class ToolStep(
    /** Where the call sits in the transcript; unique even while Pi has not named the call yet. */
    val key: String,
    /** Pi's tool call id, which names the result to fetch. */
    val id: String,
    val name: String,
    val args: JsonObject,
    val status: StepStatus,
    val output: String? = null,
    val diff: String? = null,
    val outputDeferred: Boolean = false,
    val durationMs: Long? = null,
) {
    val live: Boolean get() = status == StepStatus.Running || status == StepStatus.Streaming

    /** What the step worked on: the file it touched, else the command or pattern it ran. */
    val target: String?
        get() = listOf("path", "file_path", "command", "pattern")
            .firstNotNullOfOrNull { key -> args.string(key)?.takeIf { it.isNotEmpty() } }
            ?.lineSequence()?.first()

    val text: String get() = target?.let { "$name $it" } ?: name
}

data class ThinkingStep(val id: String, val text: String, val streaming: Boolean)

data class MessageStep(val id: String, val text: String)

sealed interface TraceItem {
    val id: String

    data class Thinking(val step: ThinkingStep) : TraceItem {
        override val id: String get() = step.id
    }

    data class Message(val step: MessageStep) : TraceItem {
        override val id: String get() = step.id
    }

    data class Tool(val step: ToolStep) : TraceItem {
        override val id: String get() = step.key
    }

    data class Deferred(
        override val id: String,
        val messageIndex: Long,
        val contentIndex: Int,
        val endIndex: Int,
        val calls: List<ToolStep>,
        val thoughts: Int,
    ) : TraceItem
}

data class TraceRange(val from: Long, val end: Long)

data class TurnMetrics(val durationMs: Long? = null, val tokens: Long? = null, val cost: Double? = null) {
    val empty: Boolean get() = durationMs == null && tokens == null
}

enum class NoteKind { Error, Stopped, Custom }

enum class SummaryKind { Compacted, Branch }

/** An image the human attached, as Pi stores it: base64 data and its media type. */
data class UserImage(val mimeType: String, val data: String)

sealed interface Block {
    val id: String

    data class User(override val id: String, val text: String, val images: List<UserImage>) : Block
    data class Text(override val id: String, val text: String, val streaming: Boolean) : Block
    data class Trace(override val id: String, val items: List<TraceItem>) : Block {
        val range: TraceRange?
            get() {
                val from = items.firstNotNullOfOrNull { (it as? TraceItem.Deferred)?.messageIndex } ?: return null
                val end = items.asReversed().firstNotNullOfOrNull { (it as? TraceItem.Deferred)?.messageIndex } ?: from
                return TraceRange(from, end + 1)
            }

        fun expand(details: Map<Long, List<JsonObject>>): List<TraceItem> = items.flatMap { item ->
            if (item !is TraceItem.Deferred) listOf(item) else {
                val calls = item.calls.associateBy { it.id }
                details[item.messageIndex].orEmpty().mapNotNull { block ->
                    val index = block.int("contentIndex") ?: return@mapNotNull null
                    if (index !in item.contentIndex until item.endIndex) return@mapNotNull null
                    val id = "m${item.messageIndex}:$index"
                    when (block.blockType()) {
                        "thinking" -> block.blockText().takeIf { it.isNotBlank() }?.let {
                            TraceItem.Thinking(ThinkingStep(id, it, streaming = false))
                        }
                        "toolCall" -> calls[block.string("id")]?.let {
                            TraceItem.Tool(it.copy(key = id, name = block.string("name").orEmpty(), args = toolArguments(block["arguments"])))
                        }
                        else -> null
                    }
                }
            }
        }
    }
    data class Bash(
        override val id: String,
        val command: String,
        val output: String,
        val exitCode: Int?,
        val running: Boolean,
        val cancelled: Boolean,
    ) : Block

    data class Summary(override val id: String, val kind: SummaryKind, val text: String) : Block
    data class Note(override val id: String, val kind: NoteKind, val text: String) : Block
    data class Metrics(override val id: String, val metrics: TurnMetrics) : Block
}

/**
 * The conversation as the screen shows it, mirroring the web client's `blocksOf`: prompts, one collapsible trace per turn
 * (thinking, intermediate replies and tool calls), final replies, `!` commands and summaries, in order. Within one assistant
 * turn everything before the trailing reply folds into a single trace, so only the final reply stays open.
 *
 * `base` is Pi's index of `view.messages[0]`: ids count from it, so loading an earlier page leaves every id alone.
 */
object Transcript {
    private sealed interface Part {
        val id: String

        data class Step(val item: TraceItem) : Part {
            override val id: String get() = item.id
        }

        data class Reply(val text: Block.Text) : Part {
            override val id: String get() = text.id
        }
    }

    fun blocks(view: ViewDto, base: Long = 0): List<Block> = buildRange(
        messages = view.messages,
        startIndex = 0,
        endIndex = view.messages.size,
        base = base,
        turns = view.turns.associate { it.timestamp to it.durationMs },
        tools = view.tools,
        running = view.running,
        streaming = view.streaming,
        bash = view.bash,
        newest = newestMessageIndex(view.messages),
        flushAtEnd = true,
    ).blocks

    internal data class BuiltRange(val blocks: List<Block>, val callIds: Set<String>)

    internal fun findTailStart(messages: List<JsonObject>): Int {
        for (i in messages.size - 1 downTo 0) {
            if (isTurnBoundary(messages[i])) return i + 1
        }
        return 0
    }

    internal fun buildPrefix(
        messages: List<JsonObject>,
        tailStart: Int,
        base: Long,
        turns: List<TurnDto>,
        tools: Map<String, JsonObject>,
    ): BuiltRange = buildRange(
        messages = messages,
        startIndex = 0,
        endIndex = tailStart,
        base = base,
        turns = turns.associate { it.timestamp to it.durationMs },
        tools = tools,
        running = false,
        streaming = null,
        bash = null,
        newest = -1,
        flushAtEnd = false,
    )

    internal fun buildTail(view: ViewDto, tailStart: Int, base: Long): List<Block> = buildRange(
        messages = view.messages,
        startIndex = tailStart,
        endIndex = view.messages.size,
        base = base,
        turns = view.turns.associate { it.timestamp to it.durationMs },
        tools = view.tools,
        running = view.running,
        streaming = view.streaming,
        bash = view.bash,
        newest = newestMessageIndex(view.messages),
        flushAtEnd = true,
    ).blocks

    private fun isTurnBoundary(message: JsonObject): Boolean = when (message.role()) {
        "user", "bashExecution", "compactionSummary", "branchSummary" -> true
        "custom" -> message.bool("display") == true
        else -> false
    }

    private fun newestMessageIndex(messages: List<JsonObject>): Int {
        // Only the newest assistant message can still have a tool running: one followed by anything but tool results was
        // cut off, e.g. by a server restart, and its unanswered calls will never get a result.
        var newest = messages.size - 1
        while (newest >= 0 && messages[newest].role() == "toolResult") newest--
        return newest
    }

    private fun buildRange(
        messages: List<JsonObject>,
        startIndex: Int,
        endIndex: Int,
        base: Long,
        turns: Map<Long, Long>,
        tools: Map<String, JsonObject>,
        running: Boolean,
        streaming: JsonObject?,
        bash: BashViewDto?,
        newest: Int,
        flushAtEnd: Boolean,
    ): BuiltRange {
        val results = HashMap<String, JsonObject>()
        for (i in startIndex until endIndex) {
            val message = messages[i]
            if (message.role() == "toolResult") {
                results[message.string("toolCallId").orEmpty()] = message
            }
        }
        val blocks = mutableListOf<Block>()
        val callIds = HashSet<String>()
        val turn = mutableListOf<Part>()
        var metrics = TurnMetrics()

        fun flush(atEnd: Boolean = false) {
            if (turn.isEmpty()) return
            val finalText = (turn.last() as? Part.Reply)?.text
            val prefix = if (finalText != null) turn.dropLast(1) else turn.toList()
            if (prefix.isNotEmpty()) {
                val items = prefix.map { part ->
                    when (part) {
                        is Part.Reply -> TraceItem.Message(MessageStep(part.id, part.text.text))
                        is Part.Step -> part.item
                    }
                }
                blocks += Block.Trace("trace-${items.first().id}", items)
            }
            if (finalText != null) blocks += finalText
            if ((!atEnd || !running) && !metrics.empty) {
                blocks += Block.Metrics("metrics-${finalText?.id ?: turn.first().id}", metrics)
            }
            metrics = TurnMetrics()
            turn.clear()
        }

        fun assistant(message: JsonObject, messageIndex: Long, isStreaming: Boolean, open: Boolean) {
            val id = "m$messageIndex"
            message.long("timestamp")?.let { turns[it] }?.let { metrics = metrics.copy(durationMs = (metrics.durationMs ?: 0) + it) }
            message.obj("usage")?.let { usage ->
                val tokens = usage.long("totalTokens") ?: 0
                val cost = (usage.obj("cost")?.get("total") as? JsonPrimitive)?.doubleOrNull ?: 0.0
                metrics = metrics.copy(tokens = (metrics.tokens ?: 0) + tokens, cost = (metrics.cost ?: 0.0) + cost)
            }
            val content = message.contentBlocks()
            content.forEachIndexed { index, block ->
                val last = index == content.size - 1
                val contentIndex = block.int("contentIndex") ?: index
                val blockId = "$id:$contentIndex"
                when (block.blockType()) {
                    "text" -> if (block.blockText().isNotBlank()) {
                        turn += Part.Reply(Block.Text(blockId, block.blockText(), isStreaming && last))
                    }

                    "thinking" -> if (isStreaming || block.blockText().isNotBlank()) {
                        turn += Part.Step(TraceItem.Thinking(ThinkingStep(blockId, block.blockText(), isStreaming && last)))
                    }

                    "toolCall" -> {
                        val callId = block.string("id").orEmpty()
                        if (callId.isNotEmpty()) callIds += callId
                        turn += Part.Step(TraceItem.Tool(toolStep(blockId, callId, results, tools, running, isStreaming, open, block)))
                    }

                    "traceSummary" -> turn += Part.Step(
                        TraceItem.Deferred(
                            id = blockId,
                            messageIndex = messageIndex,
                            contentIndex = contentIndex,
                            endIndex = block.int("endIndex") ?: contentIndex + 1,
                            calls = block.stringList("calls").mapIndexed { callIndex, callId ->
                                if (callId.isNotEmpty()) callIds += callId
                                toolStep("$blockId:$callIndex", callId, results, tools, running, isStreaming, open)
                            },
                            thoughts = block.int("thoughts") ?: 0,
                        ),
                    )
                }
            }
            when (message.string("stopReason")) {
                "error" -> {
                    flush()
                    blocks += Block.Note("$id:error", NoteKind.Error, message.string("errorMessage").orEmpty())
                }

                "aborted" -> {
                    flush()
                    blocks += Block.Note("$id:aborted", NoteKind.Stopped, "")
                }
            }
        }

        for (index in startIndex until endIndex) {
            val message = messages[index]
            val id = "m${base + index}"
            when (message.role()) {
                "user" -> {
                    flush()
                    val parts = message.contentBlocks()
                    blocks += Block.User(
                        id = id,
                        text = parts.filter { it.blockType() == "text" }.joinToString("\n") { it.blockText() },
                        images = parts.filter { it.blockType() == "image" }.map {
                            UserImage(mimeType = it.string("mimeType").orEmpty(), data = it.string("data").orEmpty())
                        },
                    )
                }

                "assistant" -> assistant(message, base + index, isStreaming = false, open = index == newest && streaming == null)
                "bashExecution" -> {
                    flush()
                    blocks += Block.Bash(
                        id = id,
                        command = message.string("command").orEmpty(),
                        output = message.string("output").orEmpty(),
                        exitCode = message.int("exitCode"),
                        running = false,
                        cancelled = message.bool("cancelled") == true,
                    )
                }

                "custom" -> if (message.bool("display") == true) {
                    flush()
                    blocks += Block.Note(id, NoteKind.Custom, toolResultText(message))
                }

                "compactionSummary" -> {
                    flush()
                    blocks += Block.Summary(id, SummaryKind.Compacted, message.string("summary").orEmpty())
                }

                "branchSummary" -> {
                    flush()
                    blocks += Block.Summary(id, SummaryKind.Branch, message.string("summary").orEmpty())
                }
            }
        }
        streaming?.let { assistant(it, base + messages.size, isStreaming = true, open = true) }
        flush(atEnd = flushAtEnd)
        bash?.let { blocks += Block.Bash("bash-${it.id}", it.command, it.output, null, running = true, cancelled = false) }
        return BuiltRange(blocks, callIds)
    }

    private fun toolStep(
        key: String,
        id: String,
        results: Map<String, JsonObject>,
        tools: Map<String, JsonObject>,
        running: Boolean,
        streaming: Boolean,
        open: Boolean,
        block: JsonObject? = null,
    ): ToolStep {
        val result = results[id]
        val run = tools[id]
        val status = when {
            result != null -> if (result.bool("isError") == true) StepStatus.Failed else StepStatus.Done
            run != null -> when {
                run.bool("running") == true -> StepStatus.Running
                run.bool("isError") == true -> StepStatus.Failed
                else -> StepStatus.Done
            }

            streaming -> StepStatus.Streaming
            open && running -> StepStatus.Running
            else -> StepStatus.Failed
        }
        val deferred = result?.bool("outputDeferred") == true
        val payload: JsonElement? = when {
            result != null && !deferred -> result
            else -> run?.get("result")?.takeUnless { it is JsonNull } ?: run?.get("partialResult")
        }
        val output = toolResultText(payload).takeIf { it.isNotEmpty() }
        val details = (payload as? JsonObject)?.get("details")
        return ToolStep(
            key = key,
            id = id,
            name = block?.string("name") ?: run?.string("toolName") ?: result?.string("toolName").orEmpty(),
            args = toolArguments(block?.get("arguments")),
            status = status,
            output = output,
            diff = toolResultDiff(details),
            outputDeferred = deferred,
            durationMs = run?.long("durationMs"),
        )
    }
}

/**
 * Layered transcript cache: keeps completed historical turn [Block] references intact across
 * streaming deltas and live tool updates, while cleanly rebuilding when history backfill prepends
 * earlier pages or changes [base].
 */
class TranscriptCache {
    private var cachedMessages: List<JsonObject>? = null
    private var cachedBase: Long = -1L
    private var cachedTurns: List<TurnDto>? = null
    private var cachedTailStart: Int = 0
    private var cachedPrefix: List<Block> = emptyList()
    private var cachedPrefixCallIds: Set<String> = emptySet()

    fun blocks(view: ViewDto, base: Long = 0): List<Block> {
        val messages = view.messages
        val tailStart = Transcript.findTailStart(messages)
        if (tailStart == 0) {
            cachedMessages = null
            cachedPrefix = emptyList()
            cachedPrefixCallIds = emptySet()
            cachedTailStart = 0
            return Transcript.buildTail(view, 0, base)
        }

        val canReusePrefix = cachedBase == base &&
            cachedTurns === view.turns &&
            cachedTailStart == tailStart &&
            prefixUnchanged(cachedMessages, messages, tailStart) &&
            (view.tools.isEmpty() || cachedPrefixCallIds.none { it in view.tools })

        val prefix = if (canReusePrefix) {
            cachedPrefix
        } else {
            val built = Transcript.buildPrefix(messages, tailStart, base, view.turns, view.tools)
            if (view.tools.isEmpty() || built.callIds.none { it in view.tools }) {
                cachedMessages = messages
                cachedBase = base
                cachedTurns = view.turns
                cachedTailStart = tailStart
                cachedPrefix = built.blocks
                cachedPrefixCallIds = built.callIds
            } else {
                cachedMessages = null
            }
            built.blocks
        }

        val tail = Transcript.buildTail(view, tailStart, base)
        if (prefix.isEmpty()) return tail
        if (tail.isEmpty()) return prefix
        return ArrayList<Block>(prefix.size + tail.size).apply {
            addAll(prefix)
            addAll(tail)
        }
    }

    private fun prefixUnchanged(previous: List<JsonObject>?, current: List<JsonObject>, tailStart: Int): Boolean {
        if (previous == null) return false
        if (previous === current) return true
        if (previous.size < tailStart || current.size < tailStart) return false
        for (i in 0 until tailStart) {
            if (previous[i] !== current[i]) return false
        }
        return true
    }
}

const val MAX_DIFF_PREVIEW_LINES = 200

enum class DiffLineKind { Meta, Added, Removed, Context }

data class DiffLine(val text: String, val kind: DiffLineKind)

data class ParsedDiff(
    val lines: List<DiffLine>,
    val totalLines: Int,
    val truncated: Boolean,
)

/** Parses a unified diff patch with optional line cap so huge edits stay responsive until expanded. */
fun parseDiff(patch: String, maxLines: Int? = MAX_DIFF_PREVIEW_LINES): ParsedDiff {
    val trimmed = patch.trimEnd('\n')
    if (trimmed.isEmpty()) return ParsedDiff(emptyList(), totalLines = 0, truncated = false)
    val all = trimmed.lines()
    val limit = if (maxLines != null && maxLines > 0 && all.size > maxLines) maxLines else all.size
    val parsed = ArrayList<DiffLine>(limit)
    for (i in 0 until limit) {
        val line = all[i]
        val kind = when {
            line.startsWith("+++") || line.startsWith("---") || line.startsWith("@@") || line.startsWith("diff ") || line.startsWith("index ") -> DiffLineKind.Meta
            line.startsWith("+") -> DiffLineKind.Added
            line.startsWith("-") -> DiffLineKind.Removed
            else -> DiffLineKind.Context
        }
        parsed += DiffLine(line, kind)
    }
    return ParsedDiff(
        lines = parsed,
        totalLines = all.size,
        truncated = limit < all.size,
    )
}

data class DiffStats(val added: Int, val removed: Int)

/** Added and removed line counts from a unified patch, if it changed anything. */
fun diffStats(patch: String?): DiffStats? {
    if (patch.isNullOrEmpty()) return null
    var added = 0
    var removed = 0
    for (line in patch.lineSequence()) {
        if (line.startsWith("+++") || line.startsWith("---")) continue
        if (line.startsWith("+")) added++ else if (line.startsWith("-")) removed++
    }
    return if (added > 0 || removed > 0) DiffStats(added, removed) else null
}

data class TraceStats(
    val toolCount: Int,
    val thoughtCount: Int,
    val messageCount: Int,
    val thinking: Boolean,
    val running: Boolean,
    val failures: Int,
    val durationMs: Long?,
    val currentTool: ToolStep?,
)

fun traceStats(items: List<TraceItem>): TraceStats {
    val tools = items.flatMap {
        when (it) {
            is TraceItem.Tool -> listOf(it.step)
            is TraceItem.Deferred -> it.calls
            else -> emptyList()
        }
    }
    val thoughts = items.mapNotNull { (it as? TraceItem.Thinking)?.step }
    val current = tools.lastOrNull { it.live }
    val thinking = thoughts.any { it.streaming }
    val running = thinking || current != null
    val durations = tools.mapNotNull { it.durationMs }
    return TraceStats(
        toolCount = tools.size,
        thoughtCount = thoughts.size + items.sumOf { (it as? TraceItem.Deferred)?.thoughts ?: 0 },
        messageCount = items.count { it is TraceItem.Message },
        thinking = thinking,
        running = running,
        failures = if (running) 0 else tools.count { it.status == StepStatus.Failed },
        durationMs = durations.takeIf { it.isNotEmpty() }?.sum(),
        currentTool = current,
    )
}

/** The words a trace summary is made of, so the line itself can be built and tested without Android resources. */
data class TraceLabels(
    val thought: String,
    val thinking: String,
    val calls: (Int) -> String,
    val messages: (Int) -> String,
)

/** One line for a folded turn, e.g. `Thought · read src/app.ts` or `Thinking… · 4 tool calls · 2.1s · bash`. */
fun traceSummary(stats: TraceStats, items: List<TraceItem>, pending: Boolean, labels: TraceLabels): String {
    val thinkingWord = if (stats.thinking || pending) labels.thinking else labels.thought
    if (stats.toolCount == 0) {
        if (stats.messageCount == 0) return thinkingWord
        val messages = labels.messages(stats.messageCount)
        return if (stats.thoughtCount == 0) messages else "$thinkingWord · $messages"
    }
    val only = if (stats.toolCount == 1) items.firstNotNullOfOrNull { (it as? TraceItem.Tool)?.step } else null
    val head = when {
        only != null && only.text.isNotBlank() && only.text.length <= 40 -> only.text
        only != null && only.name.isNotBlank() -> only.name
        else -> labels.calls(stats.toolCount)
    }
    val parts = mutableListOf(if (stats.messageCount > 0) "$head, ${labels.messages(stats.messageCount)}" else head)
    stats.durationMs?.let { parts += formatDuration(it) }
    if (stats.toolCount > 1) stats.currentTool?.name?.takeIf { it.isNotBlank() }?.let { parts += it }
    val summary = parts.joinToString(" · ")
    if (stats.thoughtCount == 0 || stats.currentTool != null) return summary
    return "$thinkingWord · $summary"
}

/** First meaningful line of a block of prose, collapsed to single spaces. */
fun firstLine(text: String): String =
    text.lineSequence().map { it.trim() }.firstOrNull { it.isNotEmpty() }?.replace(Regex("\\s+"), " ").orEmpty()

fun formatDuration(ms: Long): String =
    if (ms < 1000) "${ms}ms" else String.format(Locale.ROOT, "%.1fs", ms / 1000.0)

fun formatTokens(tokens: Long): String = when {
    tokens < 1000 -> tokens.toString()
    tokens < 10_000 -> trimZero(String.format(Locale.ROOT, "%.1f", tokens / 1000.0)) + "k"
    tokens < 1_000_000 -> String.format(Locale.ROOT, "%.0f", tokens / 1000.0) + "k"
    else -> trimZero(String.format(Locale.ROOT, "%.1f", tokens / 1_000_000.0)) + "M"
}

fun formatCost(cost: Double): String =
    if (cost < 0.01) String.format(Locale.ROOT, "$%.4f", cost) else String.format(Locale.ROOT, "$%.2f", cost)

private fun trimZero(value: String): String = if (value.endsWith(".0")) value.dropLast(2) else value

/** The message index a history cursor (`epoch:seq`) names, which is where the loaded transcript starts. */
fun cursorStart(cursor: String?): Long =
    cursor?.let { Regex("^[A-Za-z0-9_-]{1,64}:(\\d{1,15})$").find(it.trim())?.groupValues?.get(1)?.toLongOrNull() } ?: 0
