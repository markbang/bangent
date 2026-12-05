package dev.bangent.app.data

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SavedHistoryLocationTest {
    @Test
    fun `original assistant slot and second occurrence locate the right diff fence across CRLF`() = runBlocking {
        HistoryHttp().use { http ->
            val text = "needle **needle**\r\n```sh\r\nneedle\r\n```\r\n```diff\r\n+NEEDLE needle\r\n```"
            val summary = """{"role":"assistant","content":[{"type":"traceSummary","contentIndex":0,"endIndex":3,"calls":[],"thoughts":1},{"type":"text","contentIndex":3,"text":${quoted(text)}}]}"""
            http.handle { request ->
                request.assertHistory("hist-a:12", trace = "summary")
                jsonAnswer(page("hist-a:10", user("earlier"), summary))
            }
            val prose = http.api.locateSavedHit(testAnchor, "needle", hit(11, 3, text.indexOf("**needle") + 2, occurrence = 1))
            assertEquals("m11:3", prose.focus.expand.blockId)
            assertEquals("needle", prose.focus.sourceText.substring(prose.focus.sourceRange.start, prose.focus.sourceRange.endExclusive))
            assertTrue(prose.focus.markdown)
            assertNull(prose.focus.code)
            val code = http.api.locateSavedHit(testAnchor, "needle", hit(11, 3, text.lastIndexOf("needle"), occurrence = 4))
            assertEquals(1, code.focus.code?.index)
            assertEquals(TextMatchRange(8, 14), code.focus.displayRange)
            assertTrue(code.focus.expand.expandDiff)
            assertEquals(10L, code.base)
            assertEquals(2, http.requests.get())
        }
    }

    @Test
    fun `folded thinking and tool target use the one versioned trace slot not live details`() = runBlocking {
        HistoryHttp().use { http ->
            http.handle { request ->
                if (request.url.encodedPath.endsWith("/trace")) {
                    assertEquals("hist-a:9", request.url.queryParameter("from"))
                    assertEquals("10", request.url.queryParameter("end"))
                    jsonAnswer(traceDetail)
                } else {
                    request.assertHistory("hist-a:10", trace = "summary")
                    jsonAnswer(page("hist-a:9", assistant))
                }
            }
            val thought = http.api.locateSavedHit(testAnchor, "Needle", hit(9, 1, 7, occurrence = 1, field = SavedField.Thinking))
            assertEquals("m9:1", thought.focus.expand.stepId)
            assertTrue(thought.focus.expand.expandTrace && thought.focus.expand.expandStep)
            assertEquals(TextMatchRange(7, 13), thought.focus.displayRange)
            val tool = http.api.locateSavedHit(testAnchor, "needle", hit(9, 2, 13, field = SavedField.ToolTarget, call = "call-a"))
            assertEquals("call-a", tool.focus.expand.stepId)
            assertTrue(tool.focus.expand.expandTrace)
            assertNull(tool.focus.displayRange)
            assertEquals("first\nsecond needle", tool.focus.sourceText)
            assertFalse(tool.traceDetails.toString().contains("hidden-argument"))
            assertEquals(4, http.requests.get())
        }
    }

    @Test
    fun `tool result needs the same version raw page and call trace and never a raw display payload`() = runBlocking {
        HistoryHttp().use { http ->
            http.handle { request ->
                when {
                    request.url.encodedPath.endsWith("/trace") -> {
                        assertEquals("hist-a:9", request.url.queryParameter("from"))
                        assertEquals("10", request.url.queryParameter("end"))
                        jsonAnswer(traceDetail)
                    }
                    request.url.queryParameter("trace") == "summary" -> {
                        request.assertHistory("hist-a:11", trace = "summary")
                        jsonAnswer(page("hist-a:9", assistant, stub))
                    }
                    else -> {
                        request.assertHistory("host-a:11")
                        jsonAnswer(page("host-a:9", assistant, result))
                    }
                }
            }
            val diff = http.api.locateSavedHit(testAnchor, "needle", hit(10, offset = 11, occurrence = 1, field = SavedField.ToolDiff))
            assertEquals("call-a", diff.focus.expand.stepId)
            assertEquals("trace-m9:1", diff.focus.expand.blockId)
            assertTrue(diff.focus.expand.expandStep && diff.focus.expand.expandDiff)
            assertEquals(TextMatchRange(10, 16), diff.focus.displayRange)
            assertEquals(ToolOutput(diff = "+needle\r\n+ needle"), diff.toolOutputs.getValue("call-a"))
            assertFalse(diff.toString().contains("unrelated-tool-output"))
            assertEquals(3, http.requests.get())
            val invalidOutput = runCatching { http.api.locateSavedHit(testAnchor, "unrelated", hit(10, length = 9, field = SavedField.ToolOutput)) }
            assertEquals(HistoryProblem.InvalidResponse, (invalidOutput.exceptionOrNull() as HistoryReadException).problem)
        }
    }

    @Test
    fun `normal reading can request one checked earlier page without any automatic next request`() = runBlocking {
        HistoryHttp().use { http ->
            http.handle { request ->
                request.assertHistory("hist-a:80", trace = "summary")
                jsonAnswer(page("hist-a:78", user("older one"), user("older two")))
            }
            val earlier = http.api.readEarlierHistory(testAnchor, "hist-a:80")
            assertEquals("hist-a:78", earlier.before)
            assertEquals(2, earlier.messages.size)
            assertEquals(1, http.requests.get())
        }
    }

    @Test
    fun `version cursor and malformed literal positions do not return a navigable position`() = runBlocking {
        HistoryHttp().use { http ->
            http.handle { request ->
                request.assertHistory("hist-a:3", trace = "summary")
                jsonAnswer(page("hist-a:2", user("x🧩 only")))
            }
            val wrongTrace = runCatching { http.api.locateSavedHit(testAnchor, "i", hit(2, length = 1, epoch = "other")) }
            assertEquals(HistoryProblem.InvalidResponse, (wrongTrace.exceptionOrNull() as HistoryReadException).problem)
            assertEquals(0, http.requests.get())
            for (invalid in listOf(hit(2, length = 1), hit(2, offset = 2, length = 1))) {
                val failure = runCatching { http.api.locateSavedHit(testAnchor, "i", invalid) }
                assertEquals(HistoryProblem.InvalidResponse, (failure.exceptionOrNull() as HistoryReadException).problem)
            }
            assertEquals(2, http.requests.get())
        }
    }

    @Test
    fun `Unicode folds in a server hit remain valid even if the device runtime knows older Unicode`() = runBlocking {
        HistoryHttp().use { http ->
            http.handle { jsonAnswer(page(null, user("ᾀ ﬆ \uD803\uDD70"))) }
            val location = http.api.locateSavedHit(testAnchor, "\uD803\uDD50", hit(0, offset = 4, length = 2))
            assertEquals(TextMatchRange(4, 6), location.focus.displayRange)
        }
    }

    private val assistant = """{"role":"assistant","content":[{"type":"traceSummary","contentIndex":1,"endIndex":3,"calls":["call-a"],"thoughts":1}]}"""
    private val traceDetail = """{"assistants":[{"index":9,"content":[
      {"type":"thinking","contentIndex":1,"thinking":"needle needle"},
      {"type":"toolCall","contentIndex":2,"id":"call-a","name":"edit","arguments":{"path":"first\nsecond needle","irrelevant":"hidden-argument"}}
    ]}],"next":null}"""
    private val stub = """{"role":"toolResult","toolCallId":"call-a","toolName":"edit","content":[],"isError":false,"outputDeferred":true}"""
    private val result = """{"role":"toolResult","toolCallId":"call-a","toolName":"edit","content":[{"type":"text","text":"unrelated-tool-output"}],"details":{"patch":42,"diff":"+needle\r\n+ needle"},"isError":false}"""
}
