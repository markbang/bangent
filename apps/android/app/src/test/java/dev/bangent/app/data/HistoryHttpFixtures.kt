package dev.bangent.app.data

import kotlinx.serialization.json.Json
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import okhttp3.Call
import okhttp3.Cookie
import okhttp3.CookieJar
import okhttp3.EventListener
import okhttp3.HttpUrl
import okhttp3.OkHttpClient
import org.junit.Assert.assertEquals
import java.util.concurrent.atomic.AtomicInteger

internal val testAnchor = HistoryAnchor("thread", "hist-a", "host-a")
internal val wireJson = Json { encodeDefaults = true }

internal class HistoryHttp : AutoCloseable {
    private val server = MockWebServer().apply { start() }
    private val baseUrl = server.url("/")
    val origin = originOf(baseUrl)
    val cancelled = AtomicInteger()
    val requests = AtomicInteger()
    private val client = OkHttpClient.Builder()
        .cookieJar(object : CookieJar {
            override fun saveFromResponse(url: HttpUrl, cookies: List<Cookie>) = Unit
            override fun loadForRequest(url: HttpUrl) = listOf(Cookie.parse(baseUrl, "bangent_session=test")!!)
        })
        .eventListener(object : EventListener() {
            override fun canceled(call: Call) { cancelled.incrementAndGet() }
        })
        .build()
    val api = ApiClient(baseUrl, client, client, { "csrf-test" }, {})

    fun handle(answer: (RecordedRequest) -> MockResponse) {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                requests.incrementAndGet()
                return answer(request)
            }
        }
    }

    override fun close() {
        client.dispatcher.cancelAll()
        server.close()
        client.dispatcher.executorService.shutdown()
        client.connectionPool.evictAll()
    }
}

internal fun jsonAnswer(body: String, status: Int = 200): MockResponse = MockResponse.Builder()
    .code(status).addHeader("content-type", "application/json").body(body).build()

internal fun user(text: String): String = """{"role":"user","content":${quoted(text)}}"""
internal fun quoted(text: String?): String = wireJson.encodeToString(text)
internal fun page(before: String?, vararg messages: String): String =
    """{"before":${quoted(before)},"messages":[${messages.joinToString(",")}]}"""

internal fun pageAfter(after: String?, vararg messages: String): String =
    """{"after":${quoted(after)},"messages":[${messages.joinToString(",")}]}"""

internal fun hit(
    index: Int,
    slot: Int = 0,
    offset: Int = 0,
    length: Int = 6,
    occurrence: Int = 0,
    field: SavedField = SavedField.Text,
    epoch: String = "hist-a",
    call: String? = null,
): HistorySearchHit = HistorySearchHit(index.toLong(), slot, occurrence, offset, length, field, "$epoch:${index + 1}", call)

internal fun searchBatch(vararg hits: HistorySearchHit, next: String? = null, epoch: String = "hist-a"): String =
    wireJson.encodeToString(HistorySearchBatch(hits.toList(), next, epoch))

internal fun snapshot(
    vararg messages: String,
    before: String? = null,
    epoch: String? = "hist-a",
    hostCursor: String? = "host-a:820",
    title: String = "Case notes",
    host: String = "running",
    trust: String = "null",
    liveFields: String = "",
): String = """{
    "session":{"id":"thread","title":${quoted(title)}},"draft":"UNSAVED DRAFT",
    "view":{"host":{"status":${quoted(host)}},"messages":[${messages.joinToString(",")}]$liveFields},
    "cursor":${quoted(hostCursor)},"traceEpoch":${quoted(epoch)},"history":{"before":${quoted(before)}},"trust":$trust
}""".trimIndent()

internal fun RecordedRequest.assertHistoryAfter(after: String, epoch: String = "hist-a") {
    assertEquals("GET", method)
    assertEquals("/api/sessions/thread/history", url.encodedPath)
    assertEquals(after, url.queryParameter("after"))
    assertEquals(epoch, url.queryParameter("traceEpoch"))
    assertEquals("summary", url.queryParameter("trace"))
}

internal fun RecordedRequest.assertHistory(before: String, epoch: String = "hist-a", trace: String? = null, compact: String? = null) {
    assertEquals("GET", method)
    assertEquals("/api/sessions/thread/history", url.encodedPath)
    assertEquals(before, url.queryParameter("before"))
    assertEquals(epoch, url.queryParameter("traceEpoch"))
    assertEquals(trace, url.queryParameter("trace"))
    assertEquals(compact, url.queryParameter("compact"))
}
