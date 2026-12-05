package dev.bangent.app.data

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CompleteMarkdownTest {
    @Test
    fun `export reads a fresh fixed-version snapshot and every older page once before making a clean document`() = runBlocking {
        HistoryHttp().use { http ->
            val title = "讨论 /workspace/private ghp_01234567890123456789"
            val privateFields = """, "streaming":{"role":"assistant","content":[{"type":"text","text":"LIVE STREAM"}]},
                "bash":{"id":"live","command":"LIVE COMMAND"}, "tools":{"call":{"durationMs":320,"result":{"secret":"HIDDEN LIVE"}}}"""
            http.handle { request ->
                assertEquals("no-store", request.headers["cache-control"])
                when (http.requests.get()) {
                    1 -> {
                        assertEquals("/api/sessions/thread", request.url.encodedPath)
                        assertEquals("1", request.url.queryParameter("compact"))
                        assertEquals(null, request.url.queryParameter("trace"))
                        jsonAnswer(snapshot(user("NEWEST end"), before = "host-a:3", title = title, liveFields = privateFields))
                    }
                    2 -> {
                        request.assertHistory("host-a:3", compact = "1")
                        jsonAnswer(page("host-a:1", savedAssistant, savedResult))
                    }
                    3 -> {
                        request.assertHistory("host-a:1", compact = "1")
                        jsonAnswer(page(null, user("EARLIEST text; Authorization: Bearer secretsecret\nhttp://192.168.1.2/admin")))
                    }
                    else -> error("Export didn't stop at null cursor")
                }
            }
            val result = http.api.readCompleteMarkdown("thread") as MarkdownRead.Complete
            assertEquals("讨论-redacted-path-redacted.md", result.document.filename)
            val markdown = result.document.text
            assertTrue(markdown.indexOf("EARLIEST") in 0 until markdown.indexOf("MIDDLE"))
            assertTrue(markdown.indexOf("MIDDLE") in 0 until markdown.indexOf("NEWEST"))
            assertTrue(markdown.contains("`read` `[redacted-path]` (done, 320ms)"))
            assertTrue(markdown.contains("Authorization: [redacted]"))
            assertTrue(markdown.contains("[redacted-url]"))
            for (secret in listOf("secretsecret", "192.168.1.2", "01234567890123456789", "/workspace/private", "RAW TOOL", "DRAFT", "LIVE", "SECRET THINKING")) {
                assertFalse(secret, markdown.contains(secret))
            }
            assertEquals(3, http.requests.get())
            assertEquals(DeliveryResult.Issued, result.document.deliver(MarkdownDelivery.Clipboard) { assertEquals(markdown, it.text) })
            assertEquals(DeliveryResult.Failed, result.document.deliver(MarkdownDelivery.ShareText) { throw IllegalStateException("no chooser") })
        }
    }

    @Test
    fun `only a ready empty snapshot is Empty and valid single page is complete without history`() = runBlocking {
        HistoryHttp().use { http ->
            for ((body, expected) in listOf(
                snapshot() to MarkdownRead.Empty,
                snapshot(before = "host-a:1") to MarkdownRead.Failed(HistoryProblem.InvalidResponse),
                snapshot(epoch = null, hostCursor = null, host = "exited") to MarkdownRead.Failed(HistoryProblem.NotReady),
                snapshot(epoch = null, hostCursor = null, host = "stopped", trust = """{"cwd":"/workspace"}""") to MarkdownRead.Failed(HistoryProblem.NotReady),
                snapshot(hostCursor = "garbage") to MarkdownRead.Failed(HistoryProblem.InvalidResponse),
            )) {
                http.handle { jsonAnswer(body) }
                assertEquals(expected, http.api.readCompleteMarkdown("thread"))
            }
            http.handle { jsonAnswer(snapshot(user("Everything in one page"))) }
            val single = http.api.readCompleteMarkdown("thread") as MarkdownRead.Complete
            assertTrue(single.document.text.contains("Everything in one page"))
            assertEquals(6, http.requests.get())
        }
    }

    @Test
    fun `no missing tail, skipped page, stale version or HTTP failure can yield part of the export`() = runBlocking {
        for ((old, failure) in listOf(
            jsonAnswer(page(null, user("some but not all"))) to HistoryProblem.InvalidResponse,
            jsonAnswer(page("host-b:1", user("wrong host"))) to HistoryProblem.InvalidResponse,
            jsonAnswer(page("host-a:5", user("loop"))) to HistoryProblem.InvalidResponse,
            jsonAnswer(page("host-a:2", user("skipped range"))) to HistoryProblem.InvalidResponse,
            jsonAnswer("""{"messages":[${(0..4).joinToString(",") { user("complete $it") }}]}""") to HistoryProblem.InvalidResponse,
            jsonAnswer("""{"error":{"code":"stale-cursor"}}""", 409) to HistoryProblem.Changed,
            jsonAnswer("""{"error":"broken"}""", 500) to HistoryProblem.RequestFailed,
        )) HistoryHttp().use { http ->
            http.handle { request ->
                if (http.requests.get() == 1) jsonAnswer(snapshot(user("newest"), before = "host-a:5")) else {
                    request.assertHistory("host-a:5", compact = "1")
                    old
                }
            }
            assertEquals(MarkdownRead.Failed(failure), http.api.readCompleteMarkdown("thread"))
            assertEquals(2, http.requests.get())
        }
    }

    @Test
    fun `byte, time and page limits are failures and text delivery can be too large without invoking Android`() = runBlocking {
        HistoryHttp().use { http ->
            http.handle { jsonAnswer(snapshot(user("latest"), before = "host-a:3")) }
            assertEquals(MarkdownRead.Failed(HistoryProblem.Limit), http.api.readCompleteMarkdown("thread", limits = MarkdownReadLimits(pages = 1)))
            assertEquals(1, http.requests.get())

            val bigBody = snapshot(user("旧".repeat(128 * 1024 + 1)))
            http.handle { jsonAnswer(bigBody) }
            assertEquals(MarkdownRead.Failed(HistoryProblem.Limit), http.api.readCompleteMarkdown("thread", limits = MarkdownReadLimits(bytes = 10000)))
            val complete = http.api.readCompleteMarkdown("thread") as MarkdownRead.Complete
            assertEquals(DeliveryResult.TooLarge, complete.document.deliver(MarkdownDelivery.Clipboard) { error("should not issue") })
            assertEquals(DeliveryResult.TooLarge, complete.document.deliver(MarkdownDelivery.ShareText) { error("should not issue") })
            assertEquals(DeliveryResult.Issued, complete.document.deliver(MarkdownDelivery.ShareFile) { assertTrue(it.filename.endsWith(".md")) })

            http.handle { delayed(snapshot(user("already too late"))) }
            assertEquals(MarkdownRead.Failed(HistoryProblem.Limit), http.api.readCompleteMarkdown("thread", limits = MarkdownReadLimits(timeMs = 250)))
        }
    }

    @Test
    fun `cancelling an in-flight older page cannot publish a partial document`() = runBlocking {
        HistoryHttp().use { http ->
            val waiting = CompletableDeferred<Unit>()
            http.handle { request ->
                if (http.requests.get() == 1) jsonAnswer(snapshot(user("new"), before = "host-a:1")) else {
                    request.assertHistory("host-a:1", compact = "1")
                    waiting.complete(Unit)
                    delayed(page(null, user("old")))
                }
            }
            var published: MarkdownRead? = null
            val read = async { http.api.readCompleteMarkdown("thread").also { published = it } }
            withTimeout(5000) { waiting.await() }
            read.cancelAndJoin()
            assertEquals(null, published)
            assertEquals(1, http.cancelled.get())
            assertEquals(2, http.requests.get())
        }
    }

    private val savedAssistant = """{"role":"assistant","content":[
        {"type":"thinking","thinking":"SECRET THINKING"},
        {"type":"toolCall","id":"call","name":"read","arguments":{"path":"/workspace/private"}},
        {"type":"text","text":"MIDDLE text"}
    ]}"""
    private val savedResult = """{"role":"toolResult","toolCallId":"call","toolName":"read","isError":false,"outputDeferred":true,
        "content":[{"type":"text","text":"RAW TOOL OUTPUT"}],"details":{"secret":"RAW TOOL JSON"}}
    """
}
