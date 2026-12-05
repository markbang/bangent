package dev.bangent.app.data

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TranscriptSearchTest {
    @Test
    fun `findMatchRanges matches case-insensitively without overlap`() {
        val ranges = findMatchRanges("Alpha alpha ALPHA aLpHa", "alpha")
        assertEquals(
            listOf(
                TextMatchRange(0, 5),
                TextMatchRange(6, 11),
                TextMatchRange(12, 17),
                TextMatchRange(18, 23),
            ),
            ranges,
        )
        assertEquals(listOf(TextMatchRange(0, 2), TextMatchRange(2, 4)), findMatchRanges("aaaaa", "aa"))
        assertTrue(findMatchRanges("hello", "   ").isEmpty())
    }

    @Test
    fun `searchTranscript covers user, assistant prose, fenced code, tool names, and tool outputs in order`() {
        val toolCall = ToolStep(
            key = "m1:0",
            id = "call-token",
            name = "grep_token",
            args = JsonObject(mapOf("pattern" to JsonPrimitive("TokenManager"))),
            status = StepStatus.Done,
            output = "Found token in auth.kt",
        )
        val deferredCall = ToolStep(
            key = "m1:1:0",
            id = "call-deferred",
            name = "read",
            args = JsonObject(mapOf("path" to JsonPrimitive("src/Token.kt"))),
            status = StepStatus.Done,
            outputDeferred = true,
        )
        val blocks = listOf(
            Block.User(id = "m0", text = "Where is the Token stored?", images = emptyList()),
            Block.Trace(
                id = "trace-m1:0",
                items = listOf(
                    TraceItem.Tool(toolCall),
                    TraceItem.Deferred(
                        id = "m1:1",
                        messageIndex = 1,
                        contentIndex = 1,
                        endIndex = 2,
                        calls = listOf(deferredCall),
                        thoughts = 1,
                    ),
                ),
            ),
            Block.Text(
                id = "m1:2",
                text = "Here is the token helper:\n```kotlin\nfun loadToken(): String = \"ok\"\n```",
                streaming = false,
            ),
            Block.Bash(id = "m2", command = "rg token", output = "token.kt:1", exitCode = 0, running = false, cancelled = false),
            Block.Summary(id = "m3", kind = SummaryKind.Compacted, text = "Discussed token refresh"),
            Block.Metrics(id = "metrics-m1:2", metrics = TurnMetrics(durationMs = 200, tokens = 100)),
        )

        val matches = searchTranscript(
            blocks = blocks,
            rawQuery = "TOKEN",
            loadedToolOutputs = mapOf("call-deferred" to ToolOutput(text = "deferred token payload")),
        )

        assertEquals(11, matches.size)

        // 0: User prompt
        assertEquals(0, matches[0].blockIndex)
        assertEquals(TranscriptSearchSource.User, matches[0].source)
        assertEquals(TextMatchRange(13, 18), matches[0].range)
        assertFalse(matches[0].expand.expandTrace)

        // 1..3: Tool name, target, output inside Trace
        assertEquals(1, matches[1].blockIndex)
        assertEquals(TranscriptSearchSource.ToolName, matches[1].source)
        assertTrue(matches[1].expand.expandTrace)
        assertFalse(matches[1].expand.expandStep)

        assertEquals(TranscriptSearchSource.ToolName, matches[2].source)
        assertTrue(matches[2].expand.expandTrace)
        assertFalse(matches[2].expand.expandStep)

        assertEquals(TranscriptSearchSource.ToolOutput, matches[3].source)
        assertTrue(matches[3].expand.expandTrace)
        assertTrue(matches[3].expand.expandStep)
        assertEquals("call-token", matches[3].expand.stepId)

        // 4..5: Deferred tool target and loaded deferred tool output
        assertEquals(TranscriptSearchSource.ToolName, matches[4].source)
        assertEquals("call-deferred", matches[4].expand.stepId)
        assertEquals(TranscriptSearchSource.ToolOutput, matches[5].source)
        assertTrue(matches[5].expand.expandTrace)
        assertTrue(matches[5].expand.expandStep)

        // 6..7: Assistant prose and fenced code block
        assertEquals(2, matches[6].blockIndex)
        assertEquals(TranscriptSearchSource.Assistant, matches[6].source)
        assertNull(matches[6].expand.codeBlockIndex)

        assertEquals(2, matches[7].blockIndex)
        assertEquals(TranscriptSearchSource.Code, matches[7].source)
        assertEquals(0, matches[7].expand.codeBlockIndex)

        // 8..9: Bash command and output
        assertEquals(3, matches[8].blockIndex)
        assertEquals(TranscriptSearchSource.Bash, matches[8].source)
        assertEquals(3, matches[9].blockIndex)
        assertEquals(TranscriptSearchSource.Bash, matches[9].source)

        // 10: Summary block with expandSummary flag
        assertEquals(4, matches[10].blockIndex)
        assertEquals(TranscriptSearchSource.Summary, matches[10].source)
        assertTrue(matches[10].expand.expandSummary)
    }

    @Test
    fun `searchTranscript sets expandDiff only when match falls in folded large diff tail`() {
        val visibleLines = (1..MAX_DIFF_PREVIEW_LINES).joinToString("\n") { "+line $it" }
        val foldedLines = "+line ${MAX_DIFF_PREVIEW_LINES + 1} sentinel\n+line ${MAX_DIFF_PREVIEW_LINES + 2}"
        val largeDiff = "+header sentinel\n$visibleLines\n$foldedLines"

        val toolWithLargeDiff = ToolStep(
            key = "m1:0",
            id = "call-edit",
            name = "edit",
            args = JsonObject(mapOf("path" to JsonPrimitive("Big.kt"))),
            status = StepStatus.Done,
            diff = largeDiff,
        )
        val fencedLargeDiff = "```diff\n$largeDiff\n```"

        val blocks = listOf(
            Block.Trace(id = "trace-m1:0", items = listOf(TraceItem.Tool(toolWithLargeDiff))),
            Block.Text(id = "m1:1", text = fencedLargeDiff, streaming = false),
        )

        val matches = searchTranscript(blocks = blocks, rawQuery = "sentinel")
        assertEquals(4, matches.size)

        // Tool diff: first match is in preview head, second is in folded tail.
        assertEquals(TranscriptSearchSource.Diff, matches[0].source)
        assertTrue(matches[0].expand.expandTrace)
        assertTrue(matches[0].expand.expandStep)
        assertFalse(matches[0].expand.expandDiff)

        assertEquals(TranscriptSearchSource.Diff, matches[1].source)
        assertTrue(matches[1].expand.expandTrace)
        assertTrue(matches[1].expand.expandStep)
        assertTrue(matches[1].expand.expandDiff)

        // Fenced diff in assistant reply: head doesn't need expandDiff, tail does.
        assertEquals(TranscriptSearchSource.Diff, matches[2].source)
        assertEquals(0, matches[2].expand.codeBlockIndex)
        assertFalse(matches[2].expand.expandDiff)

        assertEquals(TranscriptSearchSource.Diff, matches[3].source)
        assertEquals(0, matches[3].expand.codeBlockIndex)
        assertTrue(matches[3].expand.expandDiff)
    }

    @Test
    fun `cyclic navigation and counter state wrap around and preserve anchor on refresh`() {
        assertEquals(-1, stepTranscriptSearchIndex(-1, 0, +1))
        assertEquals("0 / 0", formatTranscriptSearchCount(-1, 0))
        assertEquals(0, stepTranscriptSearchIndex(2, 3, +1))
        assertEquals(2, stepTranscriptSearchIndex(0, 3, -1))
        assertEquals("2 / 3", formatTranscriptSearchCount(1, 3))

        val blocks = listOf(
            Block.User(id = "m0", text = "alpha one", images = emptyList()),
            Block.Text(id = "m1", text = "alpha two and alpha three", streaming = false),
        )
        val initial = updateTranscriptSearchState(TranscriptSearchState(), blocks, "alpha")
        assertEquals(3, initial.totalCount)
        assertEquals(1, initial.currentNumber)
        assertEquals("1 / 3", initial.counterText)

        val second = initial.next()
        assertEquals("2 / 3", second.counterText)
        val third = second.next()
        assertEquals("3 / 3", third.counterText)
        val wrappedForward = third.next()
        assertEquals("1 / 3", wrappedForward.counterText)
        val wrappedBackward = wrappedForward.previous()
        assertEquals("3 / 3", wrappedBackward.counterText)
        assertEquals(third.activeMatch?.id, wrappedBackward.activeMatch?.id)

        // Prepending an earlier history block shifts indices, but active match stays anchored by id.
        val prepended = listOf(Block.User(id = "m-1", text = "earlier alpha", images = emptyList())) + blocks
        val anchored = updateTranscriptSearchState(second, prepended, "alpha")
        assertEquals(4, anchored.totalCount)
        assertEquals(second.activeMatch?.id, anchored.activeMatch?.id)
        assertEquals("3 / 4", anchored.counterText)

        // Clearing query resets state cleanly.
        val cleared = updateTranscriptSearchState(anchored, prepended, "   ")
        assertEquals(0, cleared.totalCount)
        assertEquals(-1, cleared.activeIndex)
        assertEquals("0 / 0", cleared.counterText)
    }
}
