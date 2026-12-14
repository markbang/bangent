package dev.bangent.app.data

import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.runBlocking
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.time.ZoneId

class ComposerModelTest {
    private val files = listOf("AGENTS.md", "apps/web/e2e/chat.e2e.ts", "apps/web/src/chat/chat-page.tsx", "docs/design/tokens.json")

    private fun labels(items: List<ComposerItem>) = items.map { it.label }

    @Test
    fun `mentions list matching project files case-insensitively`() {
        assertEquals(listOf("apps/web/e2e/chat.e2e.ts", "apps/web/src/chat/chat-page.tsx"), labels(ComposerModel.mentionItems(files, "CHAT")))
        assertEquals(emptyList<ComposerItem>(), ComposerModel.mentionItems(files, "nothing-matches"))
        assertEquals("@packages/ui/src/combobox.tsx", ComposerModel.mentionItems(listOf("packages/ui/src/combobox.tsx"), "")[0].insert)
    }

    @Test
    fun `a mention starts a line or follows whitespace`() {
        val mention = Trigger.Kind.Mention
        assertEquals(Trigger(mention, 0, 1, ""), ComposerModel.detectTrigger("@", 1))
        assertEquals(Trigger(mention, 8, 18, "app_web-2"), ComposerModel.detectTrigger("look at @app_web-2", 18))
        assertEquals(Trigger(mention, 6, 10, "doc"), ComposerModel.detectTrigger("first\n@doc", 10))
        assertEquals(Trigger(mention, 0, 11, "foo/bar.ts"), ComposerModel.detectTrigger("@foo/bar.ts", 11))
        assertNull(ComposerModel.detectTrigger("mail me@example", 15))
        assertNull(ComposerModel.detectTrigger("word@", 5))
        assertNull(ComposerModel.detectTrigger("@done ", 6))
        assertEquals(Trigger(mention, 5, 9, "app"), ComposerModel.detectTrigger("look @app later", 9))
    }

    @Test
    fun `inserting a reference leaves one space and the caret after it`() {
        val value = "see @cha and more"
        val next = ComposerModel.insertReference(value, ComposerModel.detectTrigger(value, 8)!!, "@apps/web/src/chat/chat-page.tsx")
        assertEquals("see @apps/web/src/chat/chat-page.tsx and more", next.value)
        assertEquals("see @apps/web/src/chat/chat-page.tsx ", next.value.substring(0, next.caret))
    }

    @Test
    fun `commands open only at the start of the draft`() {
        val command = Trigger.Kind.Command
        assertEquals(Trigger(command, 0, 1, ""), ComposerModel.detectTrigger("/", 1))
        assertEquals(Trigger(command, 0, 9, "skill:re"), ComposerModel.detectTrigger("/skill:re", 9))
        assertNull(ComposerModel.detectTrigger("a /model", 8))
        assertNull(ComposerModel.detectTrigger("/model now", 10))
        assertNull(ComposerModel.detectTrigger("src/app", 7))
    }

    @Test
    fun `bangent's commands come first and Pi's never shadow them`() {
        val pi = listOf("review", "skill:release", "model").map { CommandDto(name = it) }
        val all = ComposerModel.commandItems(pi, "")
        assertEquals(listOf("/model", "/thinking", "/compact", "/fork", "/clone", "/new", "/review", "/skill:release"), labels(all))
        assertTrue(all.first { it.label == "/review" }.separated)
        assertEquals(listOf("/review", "/skill:release"), labels(ComposerModel.commandItems(pi, "re")))
        assertEquals(listOf("/compact"), labels(ComposerModel.commandItems(pi, "co")))
        assertEquals(emptyList<String>(), labels(ComposerModel.commandItems(pi, "xyz")))
        assertEquals(BuiltinCommand.Fork, BuiltinCommand.of(all.first { it.label == "/fork" }))
        assertNull(BuiltinCommand.of(all.first { it.label == "/review" }))
    }

    @Test
    fun `running a command removes only its token`() {
        assertEquals(Edit("", 0), ComposerModel.removeTrigger("/mo", ComposerModel.detectTrigger("/mo", 3)!!))
    }

    @Test
    fun `a bang draft is a shell command and a double bang keeps it out of context`() {
        assertEquals(ShellCommand("ls -la", false), ComposerModel.shellCommand("!ls -la"))
        assertEquals(ShellCommand("git status", true), ComposerModel.shellCommand("  !! git status "))
        assertNull(ComposerModel.shellCommand("!"))
        assertNull(ComposerModel.shellCommand("say !hi"))
    }

    @Test
    fun `a mention names a project-relative path or nothing`() {
        assertEquals("src/main.ts", ComposerModel.mentionedPath("/work/app/src/main.ts", "/work/app"))
        assertEquals("README.md", ComposerModel.mentionedPath("./README.md", "/work/app"))
        assertEquals("src/main.ts", ComposerModel.mentionedPath("src/main.ts:12", "/work/app"))
        assertEquals("src/main.ts", ComposerModel.mentionedPath("src/main.ts:12-20", "/work/app"))
        assertNull(ComposerModel.mentionedPath("/etc/passwd", "/work/app"))
        assertNull(ComposerModel.mentionedPath("https://example.com/a.html", "/work/app"))
        assertNull(ComposerModel.mentionedPath("bun run test", "/work/app"))
    }
}

/** A server that keeps uploads in memory the way the agent does, with a hook to drop a reply after the bytes land. */
private class FakeUploads : UploadApi {
    class Stored(val size: Long) {
        val bytes = ByteArray(size.toInt())
        var offset = 0L
        var complete = false
    }

    val uploads = mutableMapOf<String, Stored>()
    val patches = mutableListOf<Pair<Long, Int>>()
    var gets = 0
    var interfere: (Stored, ByteArray) -> Unit = { _, _ -> }

    private fun reference(id: String, size: Long) = AttachmentDto(id, "shot.png", "image/png", size, "/a/$id")

    override suspend fun begin(body: BeginUploadBody): UploadAnswerDto {
        val id = "u1"
        val stored = Stored(body.size).also { uploads[id] = it }
        if (body.size == 0L) {
            stored.complete = true
            return UploadAnswerDto(UploadDto(id, body.filename, body.mediaType, 0, 0), reference(id, 0))
        }
        return UploadAnswerDto(UploadDto(id, body.filename, body.mediaType, body.size, 0))
    }

    override suspend fun state(uploadId: String): UploadAnswerDto {
        gets++
        val stored = uploads.getValue(uploadId)
        return UploadAnswerDto(UploadDto(uploadId, size = stored.size, offset = stored.offset))
    }

    override suspend fun append(uploadId: String, chunk: ByteArray, offset: Long): ChunkAnswerDto {
        patches += offset to chunk.size
        val stored = uploads.getValue(uploadId)
        interfere(stored, chunk)
        if (stored.complete) return ChunkAnswerDto(stored.size, reference(uploadId, stored.size))
        if (offset != stored.offset) {
            if (offset + chunk.size <= stored.offset) {
                if (stored.offset == stored.size) {
                    stored.complete = true
                    return ChunkAnswerDto(stored.size, reference(uploadId, stored.size))
                }
                return ChunkAnswerDto(stored.offset)
            }
            throw AppFailure.Http(409, "invalid-attachment", "The upload is ${stored.offset} bytes long.")
        }
        chunk.copyInto(stored.bytes, stored.offset.toInt())
        stored.offset += chunk.size
        if (stored.offset == stored.size) stored.complete = true
        return ChunkAnswerDto(stored.offset, if (stored.complete) reference(uploadId, stored.size) else null)
    }
}

class UploadTest {
    private fun bytes(size: Int) = ByteArray(size) { (it % 251).toByte() }

    private fun file(size: Int): PickedFile {
        val data = bytes(size)
        return PickedFile("shot.png", "image/png", size.toLong()) { offset, length -> data.copyOfRange(offset.toInt(), offset.toInt() + length) }
    }

    private fun upload(server: FakeUploads, size: Int) = runBlocking { uploadAttachment(server, file(size), pause = {}) }

    @Test
    fun `a file goes in 1 MB chunks in order and answers the attachment`() {
        val server = FakeUploads()
        val attachment = upload(server, 2_500_000)
        val mb = 1024 * 1024
        assertEquals(listOf(0L to mb, mb.toLong() to mb, 2L * mb to 2_500_000 - 2 * mb), server.patches)
        assertEquals(2_500_000L, attachment.size)
        assertArrayEquals(bytes(2_500_000), server.uploads.getValue("u1").bytes)
    }

    @Test
    fun `a chunk whose reply is lost resumes from the offset the server reports`() {
        val server = FakeUploads()
        var dropped = false
        server.interfere = { stored, chunk ->
            if (!dropped && chunk.size == 1024 * 1024) {
                dropped = true
                chunk.copyInto(stored.bytes, stored.offset.toInt())
                stored.offset += chunk.size
                throw AppFailure.Unreachable
            }
        }
        val attachment = upload(server, 1_500_000)
        assertEquals(1_500_000L, attachment.size)
        assertEquals(1, server.gets)
        assertEquals(listOf(0L, 1048576L), server.patches.map { it.first })
        assertArrayEquals(bytes(1_500_000), server.uploads.getValue("u1").bytes)
    }

    @Test
    fun `a lost reply to the last chunk still answers the attachment`() {
        val server = FakeUploads()
        var dropped = false
        server.interfere = { stored, chunk ->
            if (!dropped) {
                dropped = true
                chunk.copyInto(stored.bytes, stored.offset.toInt())
                stored.offset += chunk.size
                throw AppFailure.Unreachable
            }
        }
        val attachment = upload(server, 3)
        assertEquals("u1", attachment.id)
        assertEquals(listOf(0L to 3, 0L to 3), server.patches)
    }

    @Test
    fun `an empty file needs no chunk`() {
        val server = FakeUploads()
        assertEquals(0L, upload(server, 0).size)
        assertEquals(emptyList<Pair<Long, Int>>(), server.patches)
    }

    @Test
    fun `a refusal is not retried`() {
        val server = FakeUploads()
        server.interfere = { _, _ -> throw AppFailure.Http(413, "attachment-too-large", "too large") }
        try {
            upload(server, 10)
            fail("expected the refusal")
        } catch (failure: AppFailure.Http) {
            assertEquals(413, failure.status)
        }
        assertEquals(1, server.patches.size)
    }
}

class UsageCalendarTest {
    private fun day(date: String, total: Long) = UsageDayDto(date, TokenTotalsDto(input = total, total = total), 0.0, 1)

    @Test
    fun `lays out 53 Sunday-first weeks and leaves the days after today empty`() {
        val weeks = UsageCalendar.weeksOf("2025-11-30", "2026-12-03")
        assertEquals(UsageCalendar.WEEK_COUNT, weeks.size)
        assertEquals(listOf("2025-11-30", "2025-12-01", "2025-12-02", "2025-12-03", "2025-12-04", "2025-12-05", "2025-12-06"), weeks[0])
        assertEquals(listOf("2026-11-29", "2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", null, null), weeks.last())
    }

    @Test
    fun `the busiest day is the darkest step and equal days share one`() {
        assertEquals(mapOf("2026-01-01" to 4), UsageCalendar.levelsOf(listOf(day("2026-01-01", 5))))
        val levels = UsageCalendar.levelsOf(listOf(day("a", 1), day("b", 2), day("c", 2), day("d", 30), day("e", 0)))
        assertEquals(mapOf("a" to 1, "b" to 3, "c" to 3, "d" to 4), levels)
    }

    @Test
    fun `figures read short`() {
        assertEquals("999", formatTokens(999))
        assertEquals("8.2k", formatTokens(8_200))
        assertEquals("12k", formatTokens(12_345))
        assertEquals("1.2M", formatTokens(1_234_567))
        assertEquals("—", UsageCalendar.costText(0.0))
        assertEquals("$0.0050", UsageCalendar.costText(0.005))
        assertEquals("$1.25", UsageCalendar.costText(1.25))
        assertEquals(50, UsageCalendar.cacheHitRate(TokenTotalsDto(input = 50, cacheRead = 50)))
        assertNull(UsageCalendar.cacheHitRate(TokenTotalsDto()))
    }
}

/** What reaches the wire: methods, escaped paths, bodies and headers, answered from a canned table. */
class ApiWireTest {
    private val seen = mutableListOf<Request>()
    private val bodies = mutableListOf<String>()

    private fun client(answer: (Request) -> String = { "{}" }): ApiClient {
        val http = OkHttpClient.Builder().addInterceptor(Interceptor { chain ->
            val request = chain.request()
            seen += request
            bodies += request.body?.let { body -> Buffer().also { body.writeTo(it) }.readUtf8() } ?: "<none>"
            Response.Builder()
                .request(request)
                .protocol(Protocol.HTTP_1_1)
                .code(200)
                .message("OK")
                .body(answer(request).toResponseBody("application/json".toMediaType()))
                .build()
        }).build()
        return ApiClient("http://host:3000/".toHttpUrl(), http, http, { "token" }) {}
    }

    @Test
    fun `only root requests recent edits and older directories still decode`() = runBlocking {
        val api = client {
            if (seen.size == 1) {
                """{"entries":[],"recent":[{"path":"src/a.kt","sessionId":"s2","title":"Fix"}]}"""
            } else """{"entries":[{"name":"a.kt","kind":"file"}]}"""
        }
        assertEquals(listOf(RecentEditDto("src/a.kt", "s2", "Fix")), api.directory("s1", "").recent)
        assertTrue(api.directory("s1", "").recent.isEmpty())
        assertEquals("a.kt", api.directory("s1", "src").entries.single().name)
        assertEquals("GET", seen.first().method)
        assertEquals("/api/sessions/s1/files", seen.first().url.encodedPath)
        assertEquals(listOf("dir=&recent=1", "dir=&recent=1", "dir=src"), seen.map { it.url.encodedQuery })
    }

    @Test
    fun `removing an extension is a DELETE with a JSON body`() = runBlocking {
        client().removeExtension("@scope/pi-ext")
        val request = seen.single()
        assertEquals("DELETE", request.method)
        assertEquals("/api/settings/extensions", request.url.encodedPath)
        assertEquals("""{"name":"@scope/pi-ext"}""", bodies.single())
        assertEquals("token", request.header("x-csrf-token"))
    }

    @Test
    fun `an upload chunk is octets at an offset`() = runBlocking {
        client { """{"offset":3}""" }.appendUpload("s 1", "u/1", byteArrayOf(1, 2, 3), 1048576)
        val request = seen.single()
        assertEquals("PATCH", request.method)
        assertEquals("/api/sessions/s%201/attachments/uploads/u%2F1", request.url.encodedPath)
        assertEquals("1048576", request.header("upload-offset"))
        assertEquals("application/octet-stream", request.body?.contentType()?.let { "${it.type}/${it.subtype}" })
        assertEquals("token", request.header("x-csrf-token"))
    }

    @Test
    fun `file paths and queries travel as escaped parameters`() = runBlocking {
        val api = client { request ->
            when (request.url.encodedPath.substringAfterLast('/')) {
                "files" -> """{"entries":[],"files":[]}"""
                else -> "{}"
            }
        }
        api.directory("s1", "src/a b")
        api.searchFiles("s1", "a&b")
        assertEquals("src/a b", seen[0].url.queryParameter("dir"))
        assertEquals("a&b", seen[1].url.queryParameter("q"))
        assertEquals("/api/sessions/s1/files", seen[1].url.encodedPath)
    }

    @Test
    fun `a prompt carries attachments and behavior only when present`() = runBlocking {
        val api = client { """{"disposition":"queued"}""" }
        api.prompt("s1", "hi", "r1")
        api.prompt("s1", "", "r2", attachments = listOf("a1"), behavior = "followUp")
        val zone = ZoneId.systemDefault().id
        assertEquals("""{"text":"hi","requestId":"r1","timeZone":"$zone"}""", bodies[0])
        assertEquals("""{"text":"","requestId":"r2","attachments":["a1"],"behavior":"followUp","timeZone":"$zone"}""", bodies[1])
    }

    @Test
    fun `bash carries its request id, and the flag only when it keeps output out of context`() = runBlocking {
        val api = client()
        api.bash("s1", "ls", false, "r1")
        api.bash("s1", "ls", true, "r2")
        assertEquals("""{"command":"ls","requestId":"r1"}""", bodies[0])
        assertEquals("""{"command":"ls","excludeFromContext":true,"requestId":"r2"}""", bodies[1])
    }

    @Test
    fun `moving and sharing patch the session`() = runBlocking {
        val api = client { """{"session":{"id":"s1","title":"t","project":"p"}}""" }
        api.moveSession("s1", "p")
        api.shareSession("s1", true)
        assertEquals(listOf("PATCH", "PATCH"), seen.map { it.method })
        assertEquals("""{"project":"p"}""", bodies[0])
        assertEquals("""{"shared":true}""", bodies[1])
        assertEquals("http://host:3000/s/s1", api.sharedPage("s1"))
    }

    @Test
    fun `deleting a project and a session sends no body`() = runBlocking {
        val api = client()
        api.deleteProject("my project")
        api.deleteSession("s1")
        assertEquals("/api/projects/my%20project", seen[0].url.encodedPath)
        assertEquals(listOf("<none>", "<none>"), bodies)
    }

    @Test
    fun `a preview answers bytes with their type`() = runBlocking {
        val http = OkHttpClient.Builder().addInterceptor(Interceptor { chain ->
            seen += chain.request()
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                .body(byteArrayOf(1, 2).toResponseBody("image/png".toMediaType())).build()
        }).build()
        val file = ApiClient("http://host:3000/".toHttpUrl(), http, http, { null }) {}.preview("s1", "img/a b.png")
        assertEquals("image/png", file.mediaType)
        assertArrayEquals(byteArrayOf(1, 2), file.bytes)
        assertEquals("img/a b.png", seen.single().url.queryParameter("path"))
    }

    @Test
    fun `session snapshot, history and events request trace summaries with compact fallback`() = runBlocking {
        val http = OkHttpClient.Builder().addInterceptor(Interceptor { chain ->
            val request = chain.request()
            seen += request
            val isEvents = request.url.encodedPath.endsWith("/events")
            val body = if (isEvents) {
                "id: e1:21\ndata: {\"type\":\"bangent_moved\",\"sessionId\":\"s2\"}\n\n"
                    .toResponseBody("text/event-stream".toMediaType())
            } else {
                "{}".toResponseBody("application/json".toMediaType())
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("OK").body(body).build()
        }).build()
        val api = ApiClient("http://host:3000/".toHttpUrl(), http, http, { "token" }) {}

        api.snapshot("s1")
        api.history("s1", "e1:20")
        val events = api.sessionEvents("s1", "e1:20").toList()

        assertEquals("/api/sessions/s1", seen[0].url.encodedPath)
        assertEquals("/api/sessions/s1/history", seen[1].url.encodedPath)
        assertEquals("e1:20", seen[1].url.queryParameter("before"))
        assertEquals("/api/sessions/s1/events", seen[2].url.encodedPath)
        for (request in seen) {
            assertEquals("summary", request.url.queryParameter("trace"))
            assertEquals("1", request.url.queryParameter("compact"))
        }
        assertEquals("e1:20", seen[2].header("last-event-id"))
        assertEquals(listOf(SseEvent("e1:21", """{"type":"bangent_moved","sessionId":"s2"}""")), events)
    }

    @Test
    fun `toolResult queries by call id and decodes text and diff details`() = runBlocking {
        val api = client { """{"content":[{"type":"text","text":"Edited"}],"details":{"diff":"-old\n+new"}}""" }
        val answer = api.toolResult("s1", "call/1")
        val request = seen.single()
        assertEquals("GET", request.method)
        assertEquals("/api/sessions/s1/tool-result", request.url.encodedPath)
        assertEquals("call/1", request.url.queryParameter("call"))
        assertEquals(ToolOutput(text = "Edited", diff = "-old\n+new"), toolOutput(answer))
    }
}
