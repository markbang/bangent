package dev.bangent.app.data

import dev.bangent.app.ui.components.MarkdownCodePosition
import dev.bangent.app.ui.components.findMarkdownCodePosition
import dev.bangent.app.ui.components.normalizedLineRange
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

internal data class SavedHistoryLocation(
    val anchor: HistoryAnchor,
    val hit: HistorySearchHit,
    val base: Long,
    val page: SavedHistoryPage,
    val focus: SavedHistoryFocus,
    val traceDetails: Map<Long, List<JsonObject>> = emptyMap(),
    val toolOutputs: Map<String, ToolOutput> = emptyMap(),
)

internal data class SavedHistoryFocus(
    val expand: TranscriptSearchExpand,
    val sourceText: String,
    val sourceRange: TextMatchRange,
    val displayRange: TextMatchRange?,
    val markdown: Boolean = false,
    val code: MarkdownCodePosition? = null,
)

private data class TextSlot(val text: String, val displayPrefix: Int)
private data class CallSpan(val messageIndex: Long, val part: JsonObject)

internal suspend fun ApiClient.locateSavedHit(anchor: HistoryAnchor, query: String, hit: HistorySearchHit): SavedHistoryLocation {
    val budget = HistoryReadBudget()
    val epoch = anchor.traceEpoch
    val end = hit.checkedEnd(epoch)
    val page = savedHistoryPage(anchor.sessionId, hit.before, epoch, SavedProjection.Summary, budget)
    val base = page.checkedBase(end, epoch)
    val message = page.messages.last()
    val index = hit.messageIndex
    val pos = hit.contentIndex
    val field = hit.field
    val blocks = Transcript.blocks(ViewDto(messages = page.messages), base)
    val range = TextMatchRange(hit.offset, hit.offset + hit.length)

    fun location(
        text: String,
        expansion: TranscriptSearchExpand,
        prefix: Int? = 0,
        markdown: Boolean = false,
        normalizeLines: Boolean = false,
        details: Map<Long, List<JsonObject>> = emptyMap(),
        outputs: Map<String, ToolOutput> = emptyMap(),
    ): SavedHistoryLocation {
        if (!validSavedRange(text, range, query.trimSearchQuery())) historyError()
        val code = if (markdown) findMarkdownCodePosition(text, range) else null
        val displayRange = when {
            code != null -> code.range
            markdown -> null
            normalizeLines -> normalizedLineRange(text, range)
            prefix != null -> TextMatchRange(prefix + range.start, prefix + range.endExclusive)
            else -> null
        }
        val focus = SavedHistoryFocus(
            expansion.copy(codeBlockIndex = code?.index, expandDiff = expansion.expandDiff || code?.diff == true),
            text, range, displayRange, markdown, code,
        )
        return SavedHistoryLocation(anchor, hit, base, page, focus, details, outputs)
    }

    fun rowId() = "m$index".also { id -> if (blocks.none { it.id == id }) historyError() }
    when (message.role()) {
        "user", "custom" -> {
            val custom = message.role() == "custom"
            if (field != (if (custom) SavedField.Note else SavedField.Text) || custom && message.bool("display") != true) historyError()
            val slot = textSlot(message["content"], pos) ?: historyError()
            val displayPrefix = if (!custom || toolResultText(message).startsWith(slot.text, slot.displayPrefix)) slot.displayPrefix else null
            return location(slot.text, TranscriptSearchExpand(rowId()), displayPrefix)
        }
        "assistant" -> {
            if (field == SavedField.Text) {
                val part = message.contentBlocks().singleOrNull { it.int("contentIndex") == pos && it.blockType() == "text" } ?: historyError()
                val id = "m$index:$pos"
                val reply = blocks.filterIsInstance<Block.Text>().singleOrNull { it.id == id }
                val trace = if (reply == null) blocks.filterIsInstance<Block.Trace>().singleOrNull { block ->
                    block.items.any { it is TraceItem.Message && it.id == id }
                } ?: historyError() else null
                val expand = if (trace == null) TranscriptSearchExpand(id)
                    else TranscriptSearchExpand(trace.id, stepId = id, expandTrace = true, expandStep = true)
                return location(part.string("text") ?: historyError(), expand, markdown = true)
            }
            if (field !in setOf(SavedField.Thinking, SavedField.ToolName, SavedField.ToolTarget)) historyError()
            val span = message.contentBlocks().singleOrNull { it.covers(pos) } ?: historyError()
            val part = traceSlot(anchor, index, pos, budget)
            val row = blocks.traceRow(index, pos)
            val id = if (field == SavedField.Thinking) {
                if (part.blockType() != "thinking" || part.bool("redacted") == true) historyError()
                "m$index:$pos"
            } else checkedToolCall(part, span, hit.toolCallId)
            val text = when (field) {
                SavedField.Thinking -> part.string("thinking")
                SavedField.ToolName -> part.string("name")
                else -> savedToolTarget(part)?.second
            } ?: historyError()
            val display = field != SavedField.ToolTarget || range.endExclusive <= text.lineSequence().first().length
            return location(text, TranscriptSearchExpand(row.id, id, expandTrace = true, expandStep = field == SavedField.Thinking),
                prefix = if (display) 0 else null, details = mapOf(index to listOf(part.forDisplay())))
        }
        "toolResult" -> {
            val id = message.string("toolCallId")?.takeIf { it.isNotEmpty() && (hit.toolCallId == null || it == hit.toolCallId) } ?: historyError()
            if (field != SavedField.ToolOutput && field != SavedField.ToolDiff) historyError()
            val call = (page.messages.lastIndex - 1 downTo 0).firstNotNullOfOrNull { i ->
                val saved = page.messages[i]
                if (saved.role() != "assistant") null
                else saved.contentBlocks().singleOrNull { it.blockType() == "traceSummary" && id in it.stringList("calls") }
                    ?.let { CallSpan(base + i, it) }
            } ?: historyError()
            val raw = savedHistoryPage(anchor.sessionId, "${anchor.hostEpoch}:$end", epoch, SavedProjection.Raw, budget)
            raw.checkedBase(end, anchor.hostEpoch)
            val result = raw.messages.last()
            if (result.role() != "toolResult" || result.string("toolCallId") != id || result.bool("isError") != message.bool("isError")) historyError()
            val detail = traceParts(anchor, call.messageIndex, budget).singleOrNull { it.blockType() == "toolCall" && it.string("id") == id } ?: historyError()
            val callSlot = detail.int("contentIndex")?.takeIf { call.part.covers(it) } ?: historyError()
            val row = blocks.traceRow(call.messageIndex, callSlot)
            val patch = if (result.bool("isError") == true) null else toolResultDiff(result["details"])
            val expand = TranscriptSearchExpand(row.id, id, expandTrace = true, expandStep = true, expandDiff = field == SavedField.ToolDiff)
            val details = mapOf(call.messageIndex to listOf(detail.forDisplay()))
            if (field == SavedField.ToolDiff && pos == 0 && patch != null) {
                return location(patch, expand, normalizeLines = true, details = details, outputs = mapOf(id to ToolOutput(diff = patch)))
            }
            if (field == SavedField.ToolOutput && patch == null) {
                val slot = textSlot(result["content"], pos) ?: historyError()
                val output = toolResultText(result)
                val prefix = slot.displayPrefix.takeIf { output.startsWith(slot.text, it) }
                return location(slot.text, expand, prefix, details = details, outputs = mapOf(id to ToolOutput(text = output)))
            }
        }
        "bashExecution" -> {
            if (pos != 0) historyError()
            val key = when (field) {
                SavedField.BashCommand -> "command"
                SavedField.BashOutput -> "output"
                else -> historyError()
            }
            return location(message.string(key) ?: historyError(), TranscriptSearchExpand(rowId()))
        }
        "compactionSummary", "branchSummary" -> {
            if (pos != 0 || field != SavedField.Summary) historyError()
            return location(message.string("summary") ?: historyError(), TranscriptSearchExpand(rowId(), expandSummary = true))
        }
    }
    historyError()
}

private fun textSlot(content: JsonElement?, index: Int): TextSlot? = when (content) {
    is JsonPrimitive -> if (content.isString && index == 0) TextSlot(content.content, 0) else null
    is JsonArray -> {
        val part = content.getOrNull(index) as? JsonObject
        val text = part?.takeIf { it.blockType() == "text" }?.string("text")
        text?.let {
            val prefix = (0 until index).sumOf { i ->
                val earlier = content[i] as? JsonObject
                if (earlier?.blockType() == "text") earlier.string("text").orEmpty().length + 1 else 0
            }
            TextSlot(text, prefix)
        }
    }
    else -> null
}

private fun JsonObject.covers(index: Int): Boolean {
    val start = int("contentIndex") ?: return false
    val end = int("endIndex") ?: return false
    return blockType() == "traceSummary" && index in start until end
}

private fun List<Block>.traceRow(index: Long, slot: Int): Block.Trace = filterIsInstance<Block.Trace>().singleOrNull { block ->
    block.items.any { it is TraceItem.Deferred && it.messageIndex == index && slot in it.contentIndex until it.endIndex }
} ?: historyError()

private suspend fun ApiClient.traceParts(anchor: HistoryAnchor, index: Long, budget: HistoryReadBudget): List<JsonObject> {
    val details = savedTrace(anchor.sessionId, anchor.traceEpoch, index, budget)
    currentCoroutineContext().ensureActive()
    if (details.next != null) historyError()
    return details.assistants.singleOrNull()?.takeIf { it.index == index }?.content ?: historyError()
}

private suspend fun ApiClient.traceSlot(anchor: HistoryAnchor, index: Long, slot: Int, budget: HistoryReadBudget): JsonObject =
    traceParts(anchor, index, budget).singleOrNull { it.int("contentIndex") == slot } ?: historyError()

private fun checkedToolCall(part: JsonObject, span: JsonObject, expected: String?): String {
    if (part.blockType() != "toolCall") historyError()
    val id = part.string("id")?.takeIf { it.isNotEmpty() && (expected == null || it == expected) } ?: historyError()
    if (id !in span.stringList("calls")) historyError()
    return id
}

private val toolTargetKeys = listOf("path", "file_path", "command", "pattern")

private fun savedToolTarget(part: JsonObject): Pair<String, String>? {
    val args = part.obj("arguments") ?: return null
    return toolTargetKeys.firstNotNullOfOrNull { key ->
        val value = args[key] as? JsonPrimitive
        value?.takeIf { it.isString && it.content.isNotEmpty() }?.let { key to it.content }
    }
}

private fun JsonObject.forDisplay(): JsonObject {
    if (blockType() != "toolCall") return this
    val target = savedToolTarget(this)
    return JsonObject(mapOf(
        "type" to JsonPrimitive("toolCall"),
        "contentIndex" to (get("contentIndex") ?: JsonNull),
        "id" to (get("id") ?: JsonNull),
        "name" to (get("name") ?: JsonNull),
        "arguments" to JsonObject(target?.let { mapOf(it.first to JsonPrimitive(it.second)) }.orEmpty()),
    ))
}

private fun validSavedRange(text: String, range: TextMatchRange, needle: String): Boolean {
    fun splitsPair(at: Int) = at in 1 until text.length && text[at - 1].isHighSurrogate() && text[at].isLowSurrogate()
    if (needle.isEmpty() || range.endExclusive > text.length || splitsPair(range.start) || splitsPair(range.endExclusive)) return false
    if (text.codePointCount(range.start, range.endExclusive) != needle.codePointCount(0, needle.length)) return false
    val actual = text.substring(range.start, range.endExclusive)
    // The server owns Unicode folding; JVM and Android Unicode versions can differ from its regex engine.
    return actual.any { it > '\u007f' } || needle.any { it > '\u007f' } || actual.equals(needle, ignoreCase = true)
}
