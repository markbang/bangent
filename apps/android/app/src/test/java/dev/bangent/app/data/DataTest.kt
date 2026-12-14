package dev.bangent.app.data

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class SseParserTest {
    @Test
    fun `dispatches an event on a blank line`() {
        val parser = SseParser()
        assertNull(parser.feed("id: 3:9"))
        assertNull(parser.feed("data: {\"ok\":true}"))
        val event = parser.feed("")
        assertEquals("3:9", event?.id)
        assertEquals("{\"ok\":true}", event?.data)
    }

    @Test
    fun `joins multi-line data and keeps the last id`() {
        val parser = SseParser()
        parser.feed("id: 1")
        parser.feed("data: one")
        parser.feed("data: two")
        assertEquals("one\ntwo", parser.feed("")?.data)
        parser.feed("data: three")
        assertEquals("1", parser.feed("")?.id)
    }

    @Test
    fun `ignores comments and events without data`() {
        val parser = SseParser()
        assertNull(parser.feed(": ping"))
        assertNull(parser.feed("id: 4"))
        assertNull(parser.feed(""))
    }
}

class UrlsTest {
    @Test
    fun `adds http and keeps the origin`() {
        assertEquals("http://192.168.1.20:3000", originOf(normalizeInstanceUrl("192.168.1.20:3000/")))
        assertEquals("https://bangent.example.com", originOf(normalizeInstanceUrl("https://bangent.example.com")))
    }

    @Test
    fun `rejects anything that is not an origin`() {
        for (raw in listOf("", "ftp://host", "https://user:pw@host", "http://host/sub", "http://host?x=1")) {
            val failure = runCatching { normalizeInstanceUrl(raw) }.exceptionOrNull()
            assertTrue("expected $raw to fail with AppFailure", failure is AppFailure.InvalidUrl)
        }
    }

    @Test
    fun `drops a default port`() {
        val url = "http://host:80".toHttpUrl()
        assertEquals("http://host", originOf(url))
    }
}

class ChatReducerTest {
    private fun record(json: String): JsonObject = Json.parseToJsonElement(json).jsonObject

    @Test
    fun `message end updates only a supplied result without simulating a run`() {
        val note = record("""{"type":"message_end","resultId":"new","message":{"role":"custom","display":true,"content":"Reminder"}}""")
        val view = ChatReducer.fold(ViewDto(resultId = "old"), note).view
        assertEquals("new", view.resultId)
        assertFalse(view.running)
        assertFalse(view.awaitingResponse)
        val reply = record("""{"type":"message_end","message":{"role":"assistant","content":[]}}""")
        assertEquals("new", ChatReducer.fold(view, reply).view.resultId)
    }

    @Test
    fun `snapshot and settled events carry only the delivered result`() {
        val snapshot = Json.decodeFromString<SnapshotDto>("""{"view":{"resultId":"a"}}""")
        assertEquals("a", snapshot.view.resultId)
        val running = ChatReducer.fold(snapshot.view, record("""{"type":"agent_start"}""")).view
        assertNull(running.resultId)
        val settled = ChatReducer.fold(running, record("""{"type":"agent_settled","resultId":"b"}""")).view
        assertEquals("b", settled.resultId)
        assertNull(ChatReducer.fold(settled, record("""{"type":"agent_settled"}""")).view.resultId)
    }

    @Test
    fun `streams assistant text`() {
        var view = ViewDto()
        view = ChatReducer.fold(view, record("""{"type":"agent_start"}""")).view
        view = ChatReducer.fold(
            view,
            record("""{"type":"message_start","message":{"role":"assistant","content":[{"type":"text","text":""}]}}"""),
        ).view
        view = ChatReducer.fold(
            view,
            record("""{"type":"message_update","assistantMessageEvent":{"type":"text_delta","contentIndex":0,"delta":"hi"}}"""),
        ).view
        assertTrue(view.running)
        assertFalse(view.awaitingResponse)
        assertEquals("hi", view.streaming?.contentBlocks()?.firstOrNull()?.blockText())
        view = ChatReducer.fold(
            view,
            record("""{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"hi"}]}}"""),
        ).view
        assertNull(view.streaming)
        assertEquals(1, view.messages.size)
    }

    @Test
    fun `tracks tool runs until they end`() {
        var view = ViewDto()
        view = ChatReducer.fold(
            view,
            record("""{"type":"tool_execution_start","toolCallId":"t1","toolName":"bash","args":{"command":"ls"}}"""),
        ).view
        assertTrue(view.tools.getValue("t1").bool("running") == true)
        view = ChatReducer.fold(
            view,
            record("""{"type":"tool_execution_end","toolCallId":"t1","toolName":"bash","result":{"content":[{"type":"text","text":"ok"}]},"isError":false}"""),
        ).view
        val run = view.tools.getValue("t1")
        assertFalse(run.bool("running") == true)
        assertEquals("ok", toolResultText(run["result"]))
    }

    @Test
    fun `surfaces dialogs and notices`() {
        var view = ViewDto()
        view = ChatReducer.fold(
            view,
            record("""{"type":"extension_ui_request","id":"d1","method":"select","title":"Pick","options":["a","b"]}"""),
        ).view
        assertEquals(1, view.dialogs.size)
        view = ChatReducer.fold(
            view,
            record("""{"type":"extension_ui_request","method":"notify","message":"heads up","notifyType":"warning"}"""),
        ).view
        assertEquals("heads up", view.notices.last().message)
    }

    @Test
    fun `settling clears the stream and finished tools`() {
        var view = ViewDto()
        view = ChatReducer.fold(view, record("""{"type":"agent_start"}""")).view
        view = ChatReducer.fold(
            view,
            record("""{"type":"message_start","message":{"role":"assistant","content":[{"type":"text","text":"x"}]}}"""),
        ).view
        view = ChatReducer.fold(
            view,
            record("""{"type":"tool_execution_start","toolCallId":"t1","toolName":"read","args":{}}"""),
        ).view
        view = ChatReducer.fold(view, record("""{"type":"agent_settled"}""")).view
        assertNull(view.streaming)
        assertFalse(view.running)
        assertEquals(1, view.tools.size)
    }

    @Test
    fun `reset asks the caller to resnapshot`() {
        val result = ChatReducer.fold(ViewDto(), record("""{"type":"bangent_reset"}"""))
        assertTrue(result.reset)
        assertNull(result.movedTo)
    }

    @Test
    fun `moved names the replacement session without asking for a reset`() {
        val moved = ChatReducer.fold(ViewDto(), record("""{"type":"bangent_moved","sessionId":"s-next"}"""))
        assertFalse(moved.reset)
        assertEquals("s-next", moved.movedTo)
        val blank = ChatReducer.fold(ViewDto(), record("""{"type":"bangent_moved","sessionId":""}"""))
        assertNull(blank.movedTo)
    }

    @Test
    fun `host exit clears live state`() {
        var view = ViewDto()
        view = ChatReducer.fold(
            view,
            record("""{"type":"extension_ui_request","id":"d1","method":"confirm","title":"ok?"}"""),
        ).view
        view = ChatReducer.fold(view, record("""{"type":"bangent_host","status":"exited"}""")).view
        assertEquals("exited", view.host.status)
        assertTrue(view.dialogs.isEmpty())
        assertFalse(view.running)
    }

    @Test
    fun `replace messages wholesale on snapshot records`() {
        val view = ChatReducer.fold(
            ViewDto(),
            record("""{"type":"bangent_messages","messages":[{"role":"user","content":"hello"}]}"""),
        ).view
        assertEquals(1, view.messages.size)
    }
}

class TranscriptTest {
    private val json = Json { ignoreUnknownKeys = true }
    private fun view(messages: String, extra: String = ""): ViewDto =
        json.decodeFromString(ViewDto.serializer(), """{"messages":$messages$extra}""")

    private val labels = TraceLabels(
        thought = "Thought",
        thinking = "Thinking…",
        calls = { "$it tool calls" },
        messages = { if (it == 1) "$it message" else "$it messages" },
    )

    private val turn = """[
        {"role":"user","content":"fix it"},
        {"role":"assistant","timestamp":1,"usage":{"totalTokens":1200,"cost":{"total":0.002}},"content":[
            {"type":"thinking","thinking":"look first"},
            {"type":"text","text":"Reading the file."},
            {"type":"toolCall","id":"a","name":"read","arguments":{"path":"src/app.ts"}}
        ]},
        {"role":"toolResult","toolCallId":"a","isError":false,"content":[{"type":"text","text":"ok"}]},
        {"role":"assistant","timestamp":2,"content":[
            {"type":"toolCall","id":"b","name":"bash","arguments":{"command":"bun test"}}
        ]},
        {"role":"toolResult","toolCallId":"b","isError":true,"content":[{"type":"text","text":"1 failed"}]},
        {"role":"assistant","timestamp":3,"content":[{"type":"text","text":"Done."}]}
    ]"""

    @Test
    fun `a finished turn folds every step before the reply into one trace`() {
        val blocks = Transcript.blocks(view(turn, ""","turns":[{"timestamp":1,"durationMs":1500}]"""))
        assertEquals(listOf("User", "Trace", "Text", "Metrics"), blocks.map { it::class.simpleName })
        val trace = blocks[1] as Block.Trace
        assertEquals(listOf("Thinking", "Message", "Tool", "Tool"), trace.items.map { it::class.simpleName })
        assertEquals("Done.", (blocks[2] as Block.Text).text)
        assertEquals(TurnMetrics(durationMs = 1500, tokens = 1200, cost = 0.002), (blocks[3] as Block.Metrics).metrics)
    }

    @Test
    fun `a failed tool result survives once the live run is gone`() {
        val trace = Transcript.blocks(view(turn))[1] as Block.Trace
        val bash = (trace.items[3] as TraceItem.Tool).step
        assertEquals(StepStatus.Failed, bash.status)
        assertEquals("1 failed", bash.output)
        val stats = traceStats(trace.items)
        assertEquals(1, stats.failures)
        assertEquals("Thought · 2 tool calls, 1 message", traceSummary(stats, trace.items, pending = false, labels))
    }

    @Test
    fun `a deferred trace counts failed calls and expands with the original step positions`() {
        val messages = """[
          {"role":"user","content":"check"},
          {"role":"assistant","content":[
            {"type":"traceSummary","contentIndex":0,"endIndex":1,"calls":[],"thoughts":1},
            {"type":"text","contentIndex":1,"text":"Checking."},
            {"type":"traceSummary","contentIndex":2,"endIndex":3,"calls":["a"],"thoughts":0}
          ]},
          {"role":"toolResult","toolCallId":"a","isError":true,"content":[],"outputDeferred":true},
          {"role":"assistant","content":[{"type":"text","contentIndex":0,"text":"Done."}]}
        ]"""
        val blocks = Transcript.blocks(view(messages), base = 20)
        val trace = blocks[1] as Block.Trace
        val stats = traceStats(trace.items)
        assertEquals(1, stats.toolCount)
        assertEquals(1, stats.thoughtCount)
        assertEquals(1, stats.failures)
        assertEquals("Done.", (blocks[2] as Block.Text).text)
        assertEquals(TraceRange(21, 22), trace.range)

        val content = json.parseToJsonElement("""[
          {"type":"thinking","contentIndex":0,"thinking":"Check one thing"},
          {"type":"toolCall","contentIndex":2,"id":"a","name":"read","arguments":{"path":"example.txt"}}
        ]""").jsonArray.map { it.jsonObject }
        val steps = trace.expand(mapOf(21L to content))
        assertEquals(listOf("m21:0", "m21:1", "m21:2"), steps.map { it.id })
        assertEquals("Check one thing", (steps[0] as TraceItem.Thinking).step.text)
        val call = (steps[2] as TraceItem.Tool).step
        assertEquals("read example.txt", call.text)
        assertEquals(StepStatus.Failed, call.status)
        assertTrue(call.outputDeferred)
        assertNull(call.output)
    }

    @Test
    fun `an image someone sent keeps its data and media type`() {
        val blocks = Transcript.blocks(
            view(
                """[{"role":"user","content":[{"type":"text","text":"look"},{"type":"image","data":"QUJD","mimeType":"image/png"}]}]""",
            ),
        )
        val sent = blocks.single() as Block.User
        assertEquals("look", sent.text)
        assertEquals(listOf(UserImage("image/png", "QUJD")), sent.images)
    }

    @Test
    fun `ids count from the page base so earlier pages keep them`() {
        val blocks = Transcript.blocks(view(turn), base = 40)
        assertEquals("m40", blocks[0].id)
        assertEquals("trace-m41:0", blocks[1].id)
        assertEquals(40, cursorStart("e1:40"))
        assertEquals(0, cursorStart(null))
    }

    @Test
    fun `a streaming turn keeps its trace open-ended and holds back metrics`() {
        val streaming = ""","running":true,"streaming":{"role":"assistant","content":[
            {"type":"thinking","thinking":"hmm"},
            {"type":"toolCall","id":"c","name":"grep","arguments":{"pattern":"TODO"}}
        ]}"""
        val blocks = Transcript.blocks(view("""[{"role":"user","content":"go"}]""", streaming))
        assertEquals(listOf("User", "Trace"), blocks.map { it::class.simpleName })
        val items = (blocks[1] as Block.Trace).items
        val stats = traceStats(items)
        assertTrue(stats.running)
        assertEquals(StepStatus.Streaming, (items[1] as TraceItem.Tool).step.status)
        assertEquals("grep TODO", traceSummary(stats, items, pending = true, labels))
    }

    @Test
    fun `calls Pi has not named yet keep distinct keys and still read as a summary`() {
        val streaming = ""","running":true,"streaming":{"role":"assistant","content":[
            {"type":"toolCall","id":"","name":"","arguments":{}},
            {"type":"toolCall","id":"","name":"","arguments":{}}
        ]}"""
        val first = (Transcript.blocks(view("""[{"role":"user","content":"a"}]""", streaming)).last() as Block.Trace).items
        assertEquals(2, first.map { it.id }.toSet().size)
        val single = listOf(first.first())
        assertEquals("1 tool calls", traceSummary(traceStats(single), single, pending = true, labels))
    }

    @Test
    fun `stopped and errored turns end with a note`() {
        val blocks = Transcript.blocks(
            view("""[{"role":"assistant","stopReason":"aborted","content":[{"type":"text","text":"partial"}]}]"""),
        )
        assertEquals(NoteKind.Stopped, (blocks.last() as Block.Note).kind)
    }

    @Test
    fun `durations, tokens and diffs read like the web client`() {
        assertEquals("850ms", formatDuration(850))
        assertEquals("2.1s", formatDuration(2100))
        assertEquals("1.2k", formatTokens(1200))
        assertEquals("45k", formatTokens(45_000))
        assertEquals(DiffStats(1, 1), diffStats("--- a\n+++ b\n-old\n+new"))
    }

    @Test
    fun `deferred tool results keep status and wait for on-demand fetch`() {
        val compact = """[
            {"role":"user","content":"edit it"},
            {"role":"assistant","timestamp":1,"content":[
                {"type":"toolCall","id":"c1","name":"edit","arguments":{"path":"a.kt"}},
                {"type":"toolCall","id":"c2","name":"bash","arguments":{"command":"test"}}
            ]},
            {"role":"toolResult","toolCallId":"c1","isError":false,"content":[],"outputDeferred":true},
            {"role":"toolResult","toolCallId":"c2","isError":true,"content":[],"outputDeferred":true}
        ]"""
        val trace = Transcript.blocks(view(compact))[1] as Block.Trace
        val edit = (trace.items[0] as TraceItem.Tool).step
        val bash = (trace.items[1] as TraceItem.Tool).step
        assertTrue(edit.outputDeferred)
        assertEquals(StepStatus.Done, edit.status)
        assertNull(edit.output)
        assertNull(edit.diff)
        assertTrue(bash.outputDeferred)
        assertEquals(StepStatus.Failed, bash.status)
        assertNull(bash.output)
    }

    @Test
    fun `inline and fetched edit results read details diff and prefer patch when both exist`() {
        val inline = """[
            {"role":"user","content":"edit"},
            {"role":"assistant","timestamp":1,"content":[
                {"type":"toolCall","id":"e1","name":"edit","arguments":{"path":"a.kt"}},
                {"type":"toolCall","id":"e2","name":"edit","arguments":{"path":"b.kt"}}
            ]},
            {"role":"toolResult","toolCallId":"e1","isError":false,"content":[{"type":"text","text":"ok"}],"details":{"diff":"--- a.kt\n+++ a.kt\n-old\n+new"}},
            {"role":"toolResult","toolCallId":"e2","isError":false,"content":[{"type":"text","text":"ok"}],"details":{"diff":" 1 a","patch":"--- b.kt\n+++ b.kt\n-a\n+b"}}
        ]"""
        val trace = Transcript.blocks(view(inline))[1] as Block.Trace
        assertEquals("--- a.kt\n+++ a.kt\n-old\n+new", (trace.items[0] as TraceItem.Tool).step.diff)
        assertEquals("--- b.kt\n+++ b.kt\n-a\n+b", (trace.items[1] as TraceItem.Tool).step.diff)

        val fetchedDiff = json.decodeFromString(
            ToolResultAnswer.serializer(),
            """{"content":[{"type":"text","text":"line 1"},{"type":"text","text":"line 2"}],"details":{"diff":"-a\n+b"}}""",
        )
        assertEquals(ToolOutput(text = "line 1\nline 2", diff = "-a\n+b"), toolOutput(fetchedDiff))

        val fetchedEmpty = json.decodeFromString(ToolResultAnswer.serializer(), """{"content":[]}""")
        assertEquals(ToolOutput(text = null, diff = null), toolOutput(fetchedEmpty))
    }

    @Test
    fun `layered transcript cache reuses historical block references across streaming and preserves backfill`() {
        val cache = TranscriptCache()
        val initialMessages = """[
            {"role":"user","content":"first question"},
            {"role":"assistant","timestamp":1,"usage":{"totalTokens":500,"cost":{"total":0.001}},"content":[
                {"type":"thinking","thinking":"plan"},
                {"type":"toolCall","id":"c1","name":"read","arguments":{"path":"a.kt"}},
                {"type":"text","text":"First answer."}
            ]},
            {"role":"toolResult","toolCallId":"c1","isError":false,"content":[{"type":"text","text":"file content"}]},
            {"role":"user","content":"second question"}
        ]"""
        val baseView = view(initialMessages, ""","turns":[{"timestamp":1,"durationMs":800}],"running":true""")
        val streaming1 = json.parseToJsonElement(
            """{"role":"assistant","content":[{"type":"text","text":"Hel"}]}""",
        ).jsonObject
        val streaming2 = json.parseToJsonElement(
            """{"role":"assistant","content":[{"type":"text","text":"Hello world"}]}""",
        ).jsonObject

        val firstPass = cache.blocks(baseView.copy(streaming = streaming1), base = 10)
        val secondPass = cache.blocks(baseView.copy(streaming = streaming2), base = 10)

        assertEquals(Transcript.blocks(baseView.copy(streaming = streaming1), base = 10), firstPass)
        assertEquals(Transcript.blocks(baseView.copy(streaming = streaming2), base = 10), secondPass)
        // First turn (User, Trace, Text, Metrics) + second User prompt are all historical prefix blocks.
        assertEquals(6, firstPass.size)
        assertEquals(6, secondPass.size)
        for (i in 0 until 5) {
            assertSame("expected historical block $i to keep identical reference", firstPass[i], secondPass[i])
        }
        assertEquals("Hello world", (secondPass.last() as Block.Text).text)

        // Appending a tool step in the active trailing turn still keeps earlier turn references intact.
        val midAssistant = json.parseToJsonElement(
            """{"role":"assistant","content":[{"type":"toolCall","id":"live1","name":"bash","arguments":{"command":"ls"}}]}""",
        ).jsonObject
        val liveToolRun = json.parseToJsonElement(
            """{"toolName":"bash","running":true,"partialResult":{"content":[{"type":"text","text":"running..."}]}}""",
        ).jsonObject
        val withLiveTool = baseView.copy(
            messages = baseView.messages + midAssistant,
            streaming = null,
            tools = mapOf("live1" to liveToolRun),
        )
        val thirdPass = cache.blocks(withLiveTool, base = 10)
        assertEquals(Transcript.blocks(withLiveTool, base = 10), thirdPass)
        for (i in 0 until 5) {
            assertSame("expected historical block $i to remain stable during live tool step", firstPass[i], thirdPass[i])
        }

        // History backfill prepends an earlier page and shifts base down; IDs of existing messages stay identical.
        val earlier = json.parseToJsonElement("""{"role":"user","content":"older prompt"}""").jsonObject
        val backfilledView = baseView.copy(
            messages = listOf(earlier) + baseView.messages,
            streaming = streaming2,
        )
        val backfilled = cache.blocks(backfilledView, base = 9)
        assertEquals(Transcript.blocks(backfilledView, base = 9), backfilled)
        assertEquals("m9", backfilled[0].id)
        assertEquals(firstPass[0].id, backfilled[1].id)
        assertEquals(firstPass[4].id, backfilled[5].id)
    }

    @Test
    fun `large diff truncates cleanly for preview, expands completely, and reports full stats`() {
        val patch = buildString {
            appendLine("--- a/Big.kt")
            appendLine("+++ b/Big.kt")
            appendLine("@@ -1,600 +1,600 @@")
            repeat(500) { i ->
                appendLine(" context line $i")
                appendLine("-removed line $i")
                appendLine("+added line $i")
            }
        }
        val expectedTotal = 3 + 500 * 3
        val preview = parseDiff(patch, maxLines = MAX_DIFF_PREVIEW_LINES)
        assertTrue(preview.truncated)
        assertEquals(expectedTotal, preview.totalLines)
        assertEquals(MAX_DIFF_PREVIEW_LINES, preview.lines.size)
        assertEquals(DiffLineKind.Meta, preview.lines[0].kind)
        assertEquals(DiffLineKind.Meta, preview.lines[1].kind)
        assertEquals(DiffLineKind.Meta, preview.lines[2].kind)
        assertEquals(DiffLineKind.Context, preview.lines[3].kind)
        assertEquals(DiffLineKind.Removed, preview.lines[4].kind)
        assertEquals(DiffLineKind.Added, preview.lines[5].kind)

        val full = parseDiff(patch, maxLines = null)
        assertFalse(full.truncated)
        assertEquals(expectedTotal, full.totalLines)
        assertEquals(expectedTotal, full.lines.size)

        val stats = diffStats(patch)
        assertEquals(DiffStats(added = 500, removed = 500), stats)
    }
}
