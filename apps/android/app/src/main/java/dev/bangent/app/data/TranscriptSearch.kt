package dev.bangent.app.data

import kotlinx.serialization.json.JsonObject
import java.util.Locale

enum class TranscriptSearchSource {
    User,
    Assistant,
    Code,
    Diff,
    ToolName,
    ToolOutput,
    Thinking,
    Bash,
    Summary,
    Note,
}

/** Half-open character range `[start, endExclusive)` inside a searched text slot. */
data class TextMatchRange(
    val start: Int,
    val endExclusive: Int,
) {
    val length: Int get() = endExclusive - start
}

/** Collapsible ancestors that must expand before a match becomes visible. */
data class TranscriptSearchExpand(
    val blockId: String,
    val stepId: String? = null,
    val expandTrace: Boolean = false,
    val expandStep: Boolean = false,
    val expandSummary: Boolean = false,
    val expandDiff: Boolean = false,
    val codeBlockIndex: Int? = null,
)

data class TranscriptSearchMatch(
    /** Stable match identifier `<blockId>::<slot>::<occurrence>`. */
    val id: String,
    /** 0-based index of the containing [Block] in the searched block list. */
    val blockIndex: Int,
    /** Stable [Block.id] of the containing transcript block. */
    val blockId: String,
    /** Logical slot within the block (e.g. `user`, `prose:0`, `code:0`, `tool-name:<id>`). */
    val slot: String,
    /** 0-based occurrence index inside this slot. */
    val occurrence: Int,
    /** Half-open character range `[start, endExclusive)` inside the slot's text. */
    val range: TextMatchRange,
    val source: TranscriptSearchSource,
    val expand: TranscriptSearchExpand,
)

data class TranscriptSearchState(
    val query: String = "",
    val matches: List<TranscriptSearchMatch> = emptyList(),
    val activeIndex: Int = -1,
) {
    val totalCount: Int get() = matches.size

    /** 1-based position of the active match, or `0` when there are no matches. */
    val currentNumber: Int
        get() = if (matches.isEmpty() || activeIndex !in matches.indices) 0 else activeIndex + 1

    val activeMatch: TranscriptSearchMatch?
        get() = matches.getOrNull(activeIndex)

    /** Restrained `current / total` status string (`0 / 0` when empty). */
    val counterText: String
        get() = formatTranscriptSearchCount(activeIndex, matches.size)

    fun next(): TranscriptSearchState = copy(
        activeIndex = stepTranscriptSearchIndex(activeIndex, matches.size, +1),
    )

    fun previous(): TranscriptSearchState = copy(
        activeIndex = stepTranscriptSearchIndex(activeIndex, matches.size, -1),
    )
}

fun makeTranscriptSearchMatchId(scopeId: String, slot: String, occurrence: Int): String =
    "$scopeId::$slot::$occurrence"

/** Finds all non-overlapping, case-insensitive occurrences of [rawQuery] in [text]. */
fun findMatchRanges(text: String, rawQuery: String): List<TextMatchRange> {
    if (rawQuery.isBlank() || text.isEmpty()) return emptyList()
    val queryLength = rawQuery.length
    if (queryLength > text.length) return emptyList()
    val ranges = mutableListOf<TextMatchRange>()
    var pos = 0
    while (pos <= text.length - queryLength) {
        val found = text.indexOf(rawQuery, startIndex = pos, ignoreCase = true)
        if (found < 0) break
        val end = (found + queryLength).coerceAtMost(text.length)
        ranges += TextMatchRange(start = found, endExclusive = end)
        pos = end
    }
    return ranges
}

/** Moves forward (`+1`) or backward (`-1`) across matches with wrap-around. Returns `-1` when empty. */
fun stepTranscriptSearchIndex(current: Int, total: Int, delta: Int): Int {
    if (total <= 0) return -1
    val base = if (current !in 0 until total) 0 else current
    return (((base + delta) % total) + total) % total
}

/** Clamps an active match index into `[0, total - 1]`, or `-1` when there are no matches. */
fun clampTranscriptSearchIndex(current: Int, total: Int): Int = when {
    total <= 0 -> -1
    current < 0 -> 0
    current >= total -> total - 1
    else -> current
}

/** Formats the restrained `current / total` counter (`0 / 0` when empty). */
fun formatTranscriptSearchCount(activeIndex: Int, total: Int): String {
    if (total <= 0) return "0 / 0"
    val safe = clampTranscriptSearchIndex(activeIndex, total)
    return "${safe + 1} / $total"
}

private data class MarkdownFenceOpen(val char: Char, val length: Int, val language: String)

private sealed interface MarkdownSearchSegment {
    data class Prose(val text: String) : MarkdownSearchSegment
    data class Code(
        val language: String,
        val code: String,
        val isDiff: Boolean,
        val codeBlockIndex: Int,
    ) : MarkdownSearchSegment
}

private fun parseSearchFenceOpen(line: String): MarkdownFenceOpen? {
    var i = 0
    while (i < line.length && i < 3 && line[i] == ' ') i++
    if (i >= line.length) return null
    val ch = line[i]
    if (ch != '`' && ch != '~') return null
    var len = 0
    while (i + len < line.length && line[i + len] == ch) len++
    if (len < 3) return null
    val rest = line.substring(i + len)
    if (ch == '`' && rest.contains('`')) return null
    val language = rest.trim().takeWhile { !it.isWhitespace() }
    return MarkdownFenceOpen(ch, len, language)
}

private fun isSearchFenceClose(line: String, open: MarkdownFenceOpen): Boolean {
    var i = 0
    while (i < line.length && i < 3 && line[i] == ' ') i++
    var len = 0
    while (i + len < line.length && line[i + len] == open.char) len++
    if (len < open.length) return false
    for (j in i + len until line.length) {
        if (line[j] != ' ' && line[j] != '\t') return false
    }
    return true
}

private fun isDiffFenceLanguage(language: String): Boolean {
    val normalized = language.trim().lowercase(Locale.ROOT)
    return normalized == "diff" || normalized == "patch"
}

private fun splitMarkdownSearchSegments(source: String): List<MarkdownSearchSegment> {
    if (source.isEmpty()) return emptyList()
    val lines = source.replace("\r\n", "\n").replace('\r', '\n').split('\n')
    val segments = mutableListOf<MarkdownSearchSegment>()
    val proseLines = mutableListOf<String>()
    var codeBlockIndex = 0
    var openFence: MarkdownFenceOpen? = null
    val codeLines = mutableListOf<String>()

    fun flushProse() {
        if (proseLines.isEmpty()) return
        val text = proseLines.joinToString("\n")
        proseLines.clear()
        if (text.isNotEmpty()) {
            segments += MarkdownSearchSegment.Prose(text)
        }
    }

    fun flushCode(fence: MarkdownFenceOpen) {
        val code = codeLines.joinToString("\n")
        codeLines.clear()
        segments += MarkdownSearchSegment.Code(
            language = fence.language,
            code = code,
            isDiff = isDiffFenceLanguage(fence.language),
            codeBlockIndex = codeBlockIndex++,
        )
    }

    for (line in lines) {
        val currentFence = openFence
        if (currentFence == null) {
            val opening = parseSearchFenceOpen(line)
            if (opening != null) {
                flushProse()
                openFence = opening
            } else {
                proseLines += line
            }
        } else if (isSearchFenceClose(line, currentFence)) {
            flushCode(currentFence)
            openFence = null
        } else {
            codeLines += line
        }
    }
    openFence?.let { flushCode(it) }
    flushProse()
    return segments
}

/**
 * Computes the character offset in [patch] where lines hidden behind the collapsed diff preview begin,
 * or `null` when the entire diff fits within [maxPreviewLines].
 */
private fun diffFoldCharOffset(patch: String, maxPreviewLines: Int): Int? {
    if (maxPreviewLines <= 0) return 0
    val normalized = patch.replace("\r\n", "\n").replace('\r', '\n')
    var lineCount = 0
    var index = 0
    while (index < normalized.length) {
        if (lineCount == maxPreviewLines) return index
        val nl = normalized.indexOf('\n', startIndex = index)
        if (nl < 0) break
        lineCount++
        index = nl + 1
    }
    return null
}

private fun MutableList<TranscriptSearchMatch>.appendPlainMatches(
    text: String,
    rawQuery: String,
    blockIndex: Int,
    blockId: String,
    slot: String,
    source: TranscriptSearchSource,
    expand: TranscriptSearchExpand,
) {
    val ranges = findMatchRanges(text, rawQuery)
    ranges.forEachIndexed { occurrence, range ->
        add(
            TranscriptSearchMatch(
                id = makeTranscriptSearchMatchId(blockId, slot, occurrence),
                blockIndex = blockIndex,
                blockId = blockId,
                slot = slot,
                occurrence = occurrence,
                range = range,
                source = source,
                expand = expand,
            ),
        )
    }
}

private fun MutableList<TranscriptSearchMatch>.appendDiffMatches(
    patch: String,
    rawQuery: String,
    blockIndex: Int,
    blockId: String,
    slot: String,
    baseExpand: TranscriptSearchExpand,
    maxPreviewLines: Int,
) {
    val normalized = patch.replace("\r\n", "\n").replace('\r', '\n')
    val ranges = findMatchRanges(normalized, rawQuery)
    if (ranges.isEmpty()) return
    val foldOffset = diffFoldCharOffset(normalized, maxPreviewLines)
    ranges.forEachIndexed { occurrence, range ->
        val needsExpandDiff = foldOffset != null && range.start >= foldOffset
        add(
            TranscriptSearchMatch(
                id = makeTranscriptSearchMatchId(blockId, slot, occurrence),
                blockIndex = blockIndex,
                blockId = blockId,
                slot = slot,
                occurrence = occurrence,
                range = range,
                source = TranscriptSearchSource.Diff,
                expand = baseExpand.copy(expandDiff = needsExpandDiff),
            ),
        )
    }
}

private fun MutableList<TranscriptSearchMatch>.appendMarkdownMatches(
    markdown: String,
    rawQuery: String,
    blockIndex: Int,
    blockId: String,
    slotPrefix: String,
    baseExpand: TranscriptSearchExpand,
    maxPreviewLines: Int,
) {
    var proseIndex = 0
    for (segment in splitMarkdownSearchSegments(markdown)) {
        when (segment) {
            is MarkdownSearchSegment.Prose -> {
                appendPlainMatches(
                    text = segment.text,
                    rawQuery = rawQuery,
                    blockIndex = blockIndex,
                    blockId = blockId,
                    slot = "${slotPrefix}prose:${proseIndex++}",
                    source = TranscriptSearchSource.Assistant,
                    expand = baseExpand,
                )
            }

            is MarkdownSearchSegment.Code -> {
                val slot = "${slotPrefix}code:${segment.codeBlockIndex}"
                val codeExpand = baseExpand.copy(codeBlockIndex = segment.codeBlockIndex)
                if (segment.isDiff) {
                    appendDiffMatches(
                        patch = segment.code,
                        rawQuery = rawQuery,
                        blockIndex = blockIndex,
                        blockId = blockId,
                        slot = slot,
                        baseExpand = codeExpand,
                        maxPreviewLines = maxPreviewLines,
                    )
                } else {
                    appendPlainMatches(
                        text = segment.code,
                        rawQuery = rawQuery,
                        blockIndex = blockIndex,
                        blockId = blockId,
                        slot = slot,
                        source = TranscriptSearchSource.Code,
                        expand = codeExpand,
                    )
                }
            }
        }
    }
}

private fun MutableList<TranscriptSearchMatch>.appendToolStepMatches(
    step: ToolStep,
    rawQuery: String,
    blockIndex: Int,
    blockId: String,
    loadedToolOutputs: Map<String, ToolOutput>,
    maxPreviewLines: Int,
) {
    val headerExpand = TranscriptSearchExpand(
        blockId = blockId,
        stepId = step.id,
        expandTrace = true,
        expandStep = false,
    )
    if (step.name.isNotEmpty()) {
        appendPlainMatches(
            text = step.name,
            rawQuery = rawQuery,
            blockIndex = blockIndex,
            blockId = blockId,
            slot = "tool-name:${step.id}",
            source = TranscriptSearchSource.ToolName,
            expand = headerExpand,
        )
    }
    step.target?.takeIf { it.isNotEmpty() }?.let { target ->
        appendPlainMatches(
            text = target,
            rawQuery = rawQuery,
            blockIndex = blockIndex,
            blockId = blockId,
            slot = "tool-target:${step.id}",
            source = TranscriptSearchSource.ToolName,
            expand = headerExpand,
        )
    }

    val fetched = loadedToolOutputs[step.id]
    val diff = if (step.status == StepStatus.Done) step.diff ?: fetched?.diff else null
    if (!diff.isNullOrEmpty()) {
        appendDiffMatches(
            patch = diff,
            rawQuery = rawQuery,
            blockIndex = blockIndex,
            blockId = blockId,
            slot = "tool-diff:${step.id}",
            baseExpand = TranscriptSearchExpand(
                blockId = blockId,
                stepId = step.id,
                expandTrace = true,
                expandStep = true,
            ),
            maxPreviewLines = maxPreviewLines,
        )
    } else {
        val output = step.output ?: fetched?.text
        if (!output.isNullOrEmpty()) {
            appendPlainMatches(
                text = output,
                rawQuery = rawQuery,
                blockIndex = blockIndex,
                blockId = blockId,
                slot = "tool-output:${step.id}",
                source = TranscriptSearchSource.ToolOutput,
                expand = TranscriptSearchExpand(
                    blockId = blockId,
                    stepId = step.id,
                    expandTrace = true,
                    expandStep = true,
                ),
            )
        }
    }
}

/**
 * Searches a loaded [ViewDto] transcript case-insensitively in visual reading order.
 */
fun searchTranscript(
    view: ViewDto,
    rawQuery: String,
    base: Long = 0,
    loadedToolOutputs: Map<String, ToolOutput> = emptyMap(),
    expandedTraceDetails: Map<Long, List<JsonObject>> = emptyMap(),
    diffPreviewMaxLines: Int = MAX_DIFF_PREVIEW_LINES,
): List<TranscriptSearchMatch> = searchTranscript(
    blocks = Transcript.blocks(view, base),
    rawQuery = rawQuery,
    loadedToolOutputs = loadedToolOutputs,
    expandedTraceDetails = expandedTraceDetails,
    diffPreviewMaxLines = diffPreviewMaxLines,
)

/**
 * Searches loaded transcript [blocks] case-insensitively across user prompts, assistant prose,
 * fenced code/diff blocks, tool names/targets, tool outputs/diffs, thinking, bash runs, summaries, and notes.
 */
fun searchTranscript(
    blocks: List<Block>,
    rawQuery: String,
    loadedToolOutputs: Map<String, ToolOutput> = emptyMap(),
    expandedTraceDetails: Map<Long, List<JsonObject>> = emptyMap(),
    diffPreviewMaxLines: Int = MAX_DIFF_PREVIEW_LINES,
): List<TranscriptSearchMatch> {
    if (rawQuery.isBlank() || blocks.isEmpty()) return emptyList()
    val matches = mutableListOf<TranscriptSearchMatch>()

    blocks.forEachIndexed { blockIndex, block ->
        when (block) {
            is Block.User -> {
                matches.appendPlainMatches(
                    text = block.text,
                    rawQuery = rawQuery,
                    blockIndex = blockIndex,
                    blockId = block.id,
                    slot = "user",
                    source = TranscriptSearchSource.User,
                    expand = TranscriptSearchExpand(blockId = block.id),
                )
            }

            is Block.Text -> {
                matches.appendMarkdownMatches(
                    markdown = block.text,
                    rawQuery = rawQuery,
                    blockIndex = blockIndex,
                    blockId = block.id,
                    slotPrefix = "",
                    baseExpand = TranscriptSearchExpand(blockId = block.id),
                    maxPreviewLines = diffPreviewMaxLines,
                )
            }

            is Block.Trace -> {
                val items = if (expandedTraceDetails.isEmpty()) block.items else block.expand(expandedTraceDetails)
                val singleItem = items.size == 1
                for (item in items) {
                    when (item) {
                        is TraceItem.Thinking -> {
                            matches.appendPlainMatches(
                                text = item.step.text,
                                rawQuery = rawQuery,
                                blockIndex = blockIndex,
                                blockId = block.id,
                                slot = "thinking:${item.step.id}",
                                source = TranscriptSearchSource.Thinking,
                                expand = TranscriptSearchExpand(
                                    blockId = block.id,
                                    stepId = item.step.id,
                                    expandTrace = true,
                                    expandStep = !singleItem,
                                ),
                            )
                        }

                        is TraceItem.Message -> {
                            matches.appendMarkdownMatches(
                                markdown = item.step.text,
                                rawQuery = rawQuery,
                                blockIndex = blockIndex,
                                blockId = block.id,
                                slotPrefix = "trace-message:${item.step.id}:",
                                baseExpand = TranscriptSearchExpand(
                                    blockId = block.id,
                                    stepId = item.step.id,
                                    expandTrace = true,
                                    expandStep = !singleItem,
                                ),
                                maxPreviewLines = diffPreviewMaxLines,
                            )
                        }

                        is TraceItem.Tool -> {
                            matches.appendToolStepMatches(
                                step = item.step,
                                rawQuery = rawQuery,
                                blockIndex = blockIndex,
                                blockId = block.id,
                                loadedToolOutputs = loadedToolOutputs,
                                maxPreviewLines = diffPreviewMaxLines,
                            )
                        }

                        is TraceItem.Deferred -> {
                            for (step in item.calls) {
                                matches.appendToolStepMatches(
                                    step = step,
                                    rawQuery = rawQuery,
                                    blockIndex = blockIndex,
                                    blockId = block.id,
                                    loadedToolOutputs = loadedToolOutputs,
                                    maxPreviewLines = diffPreviewMaxLines,
                                )
                            }
                        }
                    }
                }
            }

            is Block.Bash -> {
                val baseExpand = TranscriptSearchExpand(blockId = block.id)
                matches.appendPlainMatches(
                    text = block.command,
                    rawQuery = rawQuery,
                    blockIndex = blockIndex,
                    blockId = block.id,
                    slot = "bash-command",
                    source = TranscriptSearchSource.Bash,
                    expand = baseExpand,
                )
                val output = block.output.trimEnd('\n')
                if (output.isNotEmpty()) {
                    matches.appendPlainMatches(
                        text = output,
                        rawQuery = rawQuery,
                        blockIndex = blockIndex,
                        blockId = block.id,
                        slot = "bash-output",
                        source = TranscriptSearchSource.Bash,
                        expand = baseExpand,
                    )
                }
            }

            is Block.Summary -> {
                matches.appendPlainMatches(
                    text = block.text,
                    rawQuery = rawQuery,
                    blockIndex = blockIndex,
                    blockId = block.id,
                    slot = "summary",
                    source = TranscriptSearchSource.Summary,
                    expand = TranscriptSearchExpand(
                        blockId = block.id,
                        expandSummary = true,
                    ),
                )
            }

            is Block.Note -> {
                matches.appendPlainMatches(
                    text = block.text,
                    rawQuery = rawQuery,
                    blockIndex = blockIndex,
                    blockId = block.id,
                    slot = "note",
                    source = TranscriptSearchSource.Note,
                    expand = TranscriptSearchExpand(blockId = block.id),
                )
            }

            is Block.Metrics -> Unit
        }
    }

    return matches
}

/**
 * Recomputes [TranscriptSearchState] when either [query] or [blocks] changes.
 * Keeps the user's active match anchored by stable match id while the same query stays active,
 * and jumps to match 0 (or -1 if empty) when the query changes.
 */
fun updateTranscriptSearchState(
    previous: TranscriptSearchState,
    blocks: List<Block>,
    query: String,
    loadedToolOutputs: Map<String, ToolOutput> = emptyMap(),
    expandedTraceDetails: Map<Long, List<JsonObject>> = emptyMap(),
    diffPreviewMaxLines: Int = MAX_DIFF_PREVIEW_LINES,
): TranscriptSearchState {
    if (query.isBlank()) {
        return TranscriptSearchState(query = query, matches = emptyList(), activeIndex = -1)
    }
    val matches = searchTranscript(
        blocks = blocks,
        rawQuery = query,
        loadedToolOutputs = loadedToolOutputs,
        expandedTraceDetails = expandedTraceDetails,
        diffPreviewMaxLines = diffPreviewMaxLines,
    )
    if (matches.isEmpty()) {
        return TranscriptSearchState(query = query, matches = emptyList(), activeIndex = -1)
    }
    val nextIndex = if (query == previous.query) {
        val anchoredId = previous.activeMatch?.id
        val preserved = anchoredId?.let { id -> matches.indexOfFirst { it.id == id } } ?: -1
        if (preserved >= 0) preserved else clampTranscriptSearchIndex(previous.activeIndex, matches.size)
    } else {
        0
    }
    return TranscriptSearchState(query = query, matches = matches, activeIndex = nextIndex)
}
