package dev.bangent.app.data

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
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

    @Test
    fun `tool summary reads the first argument line`() {
        val args = buildJsonObject { put("command", "echo hi\necho bye") }
        assertEquals("echo hi", toolSummary("bash", args))
    }
}
