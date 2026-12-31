package dev.bangent.app.data

import kotlinx.coroutines.runBlocking
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.SocketEffect
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Test
import java.util.concurrent.TimeUnit

class UploadTest {
    private val server = MockWebServer().apply { start() }
    private val http = OkHttpClient.Builder().retryOnConnectionFailure(false).callTimeout(5, TimeUnit.SECONDS).build()
    private val api = ApiClient(server.url("/"), http, http, { "token" }) {}.uploads("s 1")
    private val path = "/api/sessions/s%201/attachments/uploads"
    private val chunk = 1024 * 1024

    @After
    fun close() = server.close()

    private fun reply(status: Int, json: String) = server.enqueue(MockResponse.Builder().code(status).body(json).build())

    private fun loseReply() = server.enqueue(MockResponse.Builder().onResponseStart(SocketEffect.CloseSocket()).build())

    private fun upload(data: ByteArray) = runBlocking {
        uploadAttachment(api, pickedFileFromBytes("clip.png", "image/png", data)) {}
    }

    private fun request(method: String, target: String = "$path/u%2F1") =
        checkNotNull(server.takeRequest(1, TimeUnit.SECONDS)) { "Missing $method $target" }.also {
            assertEquals(method, it.method)
            assertEquals(target, it.url.encodedPath)
        }

    private fun patch(offset: Int, size: Int = chunk): ByteArray {
        val request = request("PATCH")
        assertEquals(size.toLong(), request.bodySize)
        assertEquals(offset.toString(), request.headers["upload-offset"])
        assertEquals("application/octet-stream", request.headers["Content-Type"])
        assertEquals("token", request.headers["x-csrf-token"])
        return checkNotNull(request.body).toByteArray()
    }

    @Test
    fun `a picked file crosses the HTTP client in ordered 1 MB chunks`() {
        val data = ByteArray(2_500_000) { (it % 251).toByte() }
        reply(201, """{"upload":{"id":"u/1","size":2500000,"offset":0}}""")
        reply(202, """{"offset":1048576}""")
        reply(202, """{"offset":2097152}""")
        reply(201, """{"offset":2500000,"attachment":{"id":"att-1","size":2500000}}""")
        val attachment = upload(data)
        assertEquals("att-1", attachment.id)
        assertEquals(data.size.toLong(), attachment.size)
        val begin = request("POST", path)
        val metadata = AppPreferences.json.decodeFromString<BeginUploadBody>(begin.body!!.utf8())
        assertEquals(BeginUploadBody("clip.png", "image/png", 2500000), metadata)
        assertArrayEquals(data, patch(0) + patch(chunk) + patch(2 * chunk, data.size - 2 * chunk))
        assertEquals(4, server.requestCount)
    }

    @Test
    fun `a lost response resumes at the server offset without resending the accepted chunk`() {
        val data = ByteArray(1_500_000) { (it % 251).toByte() }
        reply(201, """{"upload":{"id":"u/1","size":1500000}}""")
        loseReply()
        reply(200, """{"upload":{"id":"u/1","size":1500000,"offset":1048576}}""")
        reply(201, """{"offset":1500000,"attachment":{"id":"u/1","size":1500000}}""")
        assertEquals(1_500_000L, upload(data).size)
        request("POST", path)
        val first = patch(0)
        request("GET")
        assertArrayEquals(data, first + patch(chunk, data.size - chunk))
        assertEquals(4, server.requestCount)
    }

    @Test
    fun `a full upload after a lost final reply retries the same bytes`() {
        val data = byteArrayOf(1, 2, 3)
        reply(201, """{"upload":{"id":"u/1","size":3}}""")
        loseReply()
        reply(200, """{"upload":{"id":"u/1","size":3,"offset":3}}""")
        reply(201, """{"offset":3,"attachment":{"id":"u/1","size":3}}""")
        assertEquals("u/1", upload(data).id)
        request("POST", path)
        assertArrayEquals(data, patch(0, 3))
        request("GET")
        assertArrayEquals(data, patch(0, 3))
        assertEquals(4, server.requestCount)
    }

    @Test
    fun `an empty file needs no chunk`() {
        reply(201, """{"upload":{"id":"u/1","size":0},"attachment":{"id":"u/1","size":0}}""")
        assertEquals(0L, upload(byteArrayOf()).size)
        request("POST", path)
        assertEquals(1, server.requestCount)
    }

    @Test
    fun `a refusal is not retried`() {
        reply(201, """{"upload":{"id":"u/1","size":1}}""")
        reply(413, """{"error":{"code":"attachment-too-large","message":"too large"}}""")
        val error = runCatching { upload(byteArrayOf(1)) }.exceptionOrNull()
        assertEquals(413, (error as AppFailure.Http).status)
        request("POST", path)
        patch(0, 1)
        assertEquals(2, server.requestCount)
    }
}
