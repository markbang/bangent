package dev.bangent.app.qa

import android.util.Log
import dev.bangent.app.data.AppPreferences
import dev.bangent.app.data.originOf
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import java.io.Closeable
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

/**
 * In-process MockWebServer3 backend implementing the Bangent HTTP + SSE contract
 * for instrumentation QA tests on a real Android emulator.
 */
internal class FakeBangentServer(
    private val healthDelayMs: Long = 0L,
    private val promptDelayMs: Long = 0L,
    private val replyText: String = DEFAULT_REPLY,
    private val extraSessions: Int = 0,
) : Closeable {
    private val server = MockWebServer()
    private val closing = AtomicBoolean(false)
    private val promptLatch = CountDownLatch(1)
    private val latestPrompt = AtomicReference<String?>(null)
    private val defaultModel = AtomicReference("anthropic/claude-sonnet-4")
    private val archivedFlags = ConcurrentHashMap(
        mapOf(
            PRIMARY_SESSION_ID to false,
            SECONDARY_SESSION_ID to false,
            ARCHIVED_SESSION_ID to true,
            ARCHIVED_SECONDARY_SESSION_ID to true,
        ),
    )

    private val earlierMessages = List(56) { index ->
        val text = when (index) {
            0 -> OLDEST_HISTORY_MESSAGE
            else -> "Saved history row $index"
        }
        JsonObject(mapOf("role" to JsonPrimitive("user"), "content" to JsonPrimitive(text)))
    }

    data class HistoryRead(val before: String, val epoch: String?, val trace: String?, val compact: String?)

    val historyRequests = CopyOnWriteArrayList<HistoryRead>()
    val searchCursors = CopyOnWriteArrayList<String?>()

    val sentPrompts = CopyOnWriteArrayList<String>()
    val authenticatedWriteCsrfSeen = AtomicBoolean(false)
    val diagnosticsRequestCount = AtomicInteger(0)
    val sessionsListRequestCount = AtomicInteger(0)

    val origin: String
        get() = originOf(server.url("/"))

    fun start(): FakeBangentServer {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = route(request)
        }
        server.start()
        return this
    }

    override fun close() {
        closing.set(true)
        promptLatch.countDown()
        runCatching { server.close() }
    }

    private fun route(request: RecordedRequest): MockResponse {
        val path = request.url.encodedPath
        val method = request.method
        val accept = request.headers["Accept"].orEmpty()
        Log.i(TAG, "$method $path")

        return when {
            path == "/api/health" && method == "GET" -> {
                if (healthDelayMs > 0L) Thread.sleep(healthDelayMs)
                jsonResponse("""{"ok":true}""")
            }

            path == "/api/auth/state" && method == "GET" ->
                jsonResponse("""{"setupRequired":false}""")

            path == "/api/auth/login" && method == "POST" ->
                MockResponse.Builder()
                    .code(200)
                    .addHeader("Content-Type", "application/json; charset=utf-8")
                    .addHeader("Set-Cookie", "bangent_session=$SESSION_TOKEN; Path=/; HttpOnly; Max-Age=3600")
                    .addHeader("Set-Cookie", "bangent_csrf=$CSRF_TOKEN; Path=/; Max-Age=3600")
                    .body("""{"user":{"email":"$OWNER_EMAIL"}}""")
                    .build()

            path == "/api/auth/me" && method == "GET" -> {
                if (hasSessionCookie(request)) {
                    jsonResponse("""{"user":{"email":"$OWNER_EMAIL"}}""")
                } else {
                    jsonResponse("""{"error":"unauthorized"}""", code = 401)
                }
            }

            path == "/api/auth/logout" && method == "POST" ->
                MockResponse.Builder().code(204).build()

            path == "/api/projects" && method == "GET" ->
                jsonResponse(PROJECTS_JSON)

            path == "/api/sessions" && method == "GET" && accept.contains("text/event-stream") ->
                keepAliveSse(": session-list-open\n\n")

            path == "/api/sessions" && method == "GET" -> {
                sessionsListRequestCount.incrementAndGet()
                jsonResponse(sessionsListJson(archived = request.url.queryParameter("archived") == "1"))
            }

            path.startsWith("/api/sessions/") && !path.removePrefix("/api/sessions/").contains('/') && method == "PATCH" ->
                handlePatchSession(request, path.removePrefix("/api/sessions/"))

            path == "/api/sessions/$PRIMARY_SESSION_ID" && method == "GET" ->
                jsonResponse(snapshotJson(compact = request.url.queryParameter("trace") != "summary" && request.url.queryParameter("compact") == "1"))

            path == "/api/sessions/$PRIMARY_SESSION_ID/search" && method == "POST" -> searchHistory(request)

            path == "/api/sessions/$PRIMARY_SESSION_ID/history" && method == "GET" -> readHistory(request)

            path == "/api/sessions/$ARCHIVED_SESSION_ID" && method == "GET" ->
                jsonResponse(archivedSnapshotJson())

            path == "/api/sessions/$ARCHIVED_SESSION_ID/events" && method == "GET" ->
                keepAliveSse(": archived-session-open\n\n")

            path == "/api/sessions/$ARCHIVED_SESSION_ID/draft" && method == "PUT" ->
                MockResponse.Builder().code(204).build()

            path == "/api/sessions/$ARCHIVED_SESSION_ID/stats" && method == "GET" ->
                jsonResponse(STATS_JSON)

            path == "/api/sessions/$ARCHIVED_SESSION_ID/choices" && method == "GET" ->
                jsonResponse(CHOICES_JSON)

            path == "/api/sessions/$PRIMARY_SESSION_ID/events" && method == "GET" ->
                sessionEventsResponse(request)

            path == "/api/sessions/$PRIMARY_SESSION_ID/prompt" && method == "POST" ->
                handlePrompt(request)

            path == "/api/sessions/$PRIMARY_SESSION_ID/draft" && method == "PUT" ->
                MockResponse.Builder().code(204).build()

            path == "/api/sessions/$PRIMARY_SESSION_ID/stats" && method == "GET" ->
                jsonResponse(STATS_JSON)

            path == "/api/sessions/$PRIMARY_SESSION_ID/choices" && method == "GET" ->
                jsonResponse(CHOICES_JSON)

            path == "/api/sessions/$PRIMARY_SESSION_ID/files/check" && method == "POST" ->
                jsonResponse("""{"files":["README.md","src/SessionSync.kt","changes.diff"]}""")

            path == "/api/sessions/$PRIMARY_SESSION_ID/files" && method == "GET" ->
                handleFiles(request)

            path == "/api/sessions/$PRIMARY_SESSION_ID/preview" && method == "GET" ->
                handlePreview(request)

            path == "/api/sessions/$PRIMARY_SESSION_ID/trace" && method == "GET" -> {
                val fromRaw = request.url.queryParameter("from").orEmpty()
                val index = fromRaw.substringAfter(':', "1").toLongOrNull() ?: 1L
                jsonResponse(traceDetailsJson(index))
            }

            path == "/api/sessions/$PRIMARY_SESSION_ID/tool-result" && method == "GET" ->
                jsonResponse(TOOL_RESULT_JSON)

            path == "/api/settings" && method == "GET" ->
                jsonResponse(settingsJson(defaultModel.get()))

            path == "/api/settings/diagnostics" && method == "GET" -> {
                if (!hasSessionCookie(request)) {
                    jsonResponse("""{"error":"unauthorized"}""", code = 401)
                } else {
                    diagnosticsRequestCount.incrementAndGet()
                    MockResponse.Builder()
                        .code(200)
                        .addHeader("Content-Type", "application/json; charset=utf-8")
                        .addHeader("Cache-Control", "no-store")
                        .body(diagnosticsJson(defaultModel.get()))
                        .build()
                }
            }

            path == "/api/settings/model" && method == "PUT" -> {
                recordCsrf(request)
                val body = parseBodyObject(request)
                val provider = body?.get("provider")?.jsonPrimitive?.contentOrNull
                val model = body?.get("model")?.jsonPrimitive?.contentOrNull
                if (!provider.isNullOrBlank() && !model.isNullOrBlank()) {
                    defaultModel.set("$provider/$model")
                }
                jsonResponse(settingsJson(defaultModel.get()))
            }

            path == "/api/settings/extensions" && method == "GET" ->
                jsonResponse("""{"extensions":[{"name":"@bangent/git-tools","version":"1.2.0"}]}""")

            path == "/api/usage" && method == "GET" ->
                jsonResponse(USAGE_REPORT_JSON)

            else ->
                jsonResponse("""{"error":{"code":"not-found","message":"Unhandled QA route $method $path"}}""", code = 404)
        }
    }

    private fun handleFiles(request: RecordedRequest): MockResponse {
        val query = request.url.queryParameter("q")
        if (query != null) {
            val matches = listOf("README.md", "src/SessionSync.kt", "changes.diff")
                .filter { it.contains(query, ignoreCase = true) }
            val body = matches.joinToString(prefix = """{"files":[""", postfix = "]}") {
                JsonPrimitive(it).toString()
            }
            return jsonResponse(body)
        }
        val dir = request.url.queryParameter("dir").orEmpty()
        return when (dir) {
            "" -> jsonResponse(
                """{"entries":[{"name":"src","kind":"folder"},{"name":"README.md","kind":"file"},{"name":"changes.diff","kind":"file"}]}""",
            )
            "src" -> jsonResponse(
                """{"entries":[{"name":"SessionSync.kt","kind":"file"}]}""",
            )
            else -> jsonResponse("""{"entries":[]}""")
        }
    }

    private fun handlePreview(request: RecordedRequest): MockResponse {
        val filePath = request.url.queryParameter("path").orEmpty()
        return when (filePath) {
            "src/SessionSync.kt" -> MockResponse.Builder()
                .code(200)
                .addHeader("Content-Type", "text/plain; charset=utf-8")
                .body(SAMPLE_CODE_FILE)
                .build()

            "README.md" -> MockResponse.Builder()
                .code(200)
                .addHeader("Content-Type", "text/markdown; charset=utf-8")
                .body(SAMPLE_MARKDOWN_FILE)
                .build()

            "changes.diff" -> MockResponse.Builder()
                .code(200)
                .addHeader("Content-Type", "text/x-diff; charset=utf-8")
                .body(SAMPLE_DIFF_FILE)
                .build()

            else -> jsonResponse("""{"code":"not-found","message":"Missing $filePath"}""", code = 404)
        }
    }

    private fun handlePrompt(request: RecordedRequest): MockResponse {
        recordCsrf(request)
        val body = parseBodyObject(request)
        val promptText = body?.get("text")?.jsonPrimitive?.contentOrNull.orEmpty()
        if (promptDelayMs > 0L) Thread.sleep(promptDelayMs)
        sentPrompts.add(promptText)
        latestPrompt.set(promptText)
        promptLatch.countDown()
        return jsonResponse("""{"disposition":"started"}""")
    }

    private fun sessionEventsResponse(request: RecordedRequest): MockResponse {
        val lastEventId = request.headers["Last-Event-Id"]
        if (closing.get()) {
            return sseImmediate(": closed\n\n")
        }
        if (lastEventId == "e1:4") {
            Log.i(TAG, "SSE keepalive settled for session=$PRIMARY_SESSION_ID")
            return keepAliveSse(": settled\n\n")
        }
        while (!closing.get() && latestPrompt.get() == null) {
            promptLatch.await(500, TimeUnit.MILLISECONDS)
        }
        val promptText = latestPrompt.get()
        if (closing.get() || promptText == null) {
            return sseImmediate(": closed\n\n")
        }
        val userJson = JsonPrimitive(promptText).toString()
        val replyJson = JsonPrimitive(replyText).toString()
        val payload = buildString {
            append("id: e1:2\n")
            append("""data: {"type":"message_end","message":{"role":"user","content":$userJson}}""")
            append("\n\n")
            append("id: e1:3\n")
            append("""data: {"type":"message_end","message":{"role":"assistant","timestamp":3000,"content":[{"type":"text","contentIndex":0,"text":$replyJson}]}}""")
            append("\n\n")
            append("id: e1:4\n")
            append("""data: {"type":"agent_settled"}""")
            append("\n\n")
        }
        Log.i(
            TAG,
            "SSE emit e1:2..e1:4 for session=$PRIMARY_SESSION_ID (promptLen=${promptText.length}, bytes=${payload.toByteArray(Charsets.UTF_8).size})",
        )
        return keepAliveSse(payload)
    }

    private fun sseImmediate(payload: String): MockResponse =
        MockResponse.Builder()
            .code(200)
            .addHeader("Content-Type", "text/event-stream")
            .body(payload)
            .build()

    private fun keepAliveSse(payload: String): MockResponse {
        val keepAliveLine = ": keepalive\n\n"
        val payloadBytes = payload.toByteArray(Charsets.UTF_8).size.toLong()
        val burstBytes = (payloadBytes + keepAliveLine.length).coerceAtLeast(1L)
        val repeatCount = ((burstBytes * 36) / keepAliveLine.length + 1).toInt()
        return MockResponse.Builder()
            .code(200)
            .addHeader("Content-Type", "text/event-stream")
            .body(payload + keepAliveLine.repeat(repeatCount))
            .throttleBody(burstBytes, 5, TimeUnit.SECONDS)
            .build()
    }

    private fun hasSessionCookie(request: RecordedRequest): Boolean =
        request.headers["Cookie"]?.split("; ")?.contains("bangent_session=$SESSION_TOKEN") == true

    private fun recordCsrf(request: RecordedRequest) {
        if (request.headers["x-csrf-token"] == CSRF_TOKEN) {
            authenticatedWriteCsrfSeen.set(true)
        }
    }

    private fun parseBodyObject(request: RecordedRequest) =
        runCatching {
            AppPreferences.json.parseToJsonElement(request.body?.utf8().orEmpty()).jsonObject
        }.getOrNull()

    private fun jsonResponse(body: String, code: Int = 200): MockResponse =
        MockResponse.Builder()
            .code(code)
            .addHeader("Content-Type", "application/json; charset=utf-8")
            .body(body)
            .build()

    private fun handlePatchSession(request: RecordedRequest, sessionId: String): MockResponse {
        if (!hasSessionCookie(request)) {
            return jsonResponse("""{"error":"unauthorized"}""", code = 401)
        }
        if (!archivedFlags.containsKey(sessionId)) {
            return jsonResponse("""{"error":{"code":"not-found","message":"Session not found"}}""", code = 404)
        }
        recordCsrf(request)
        val body = parseBodyObject(request)
        body?.get("archived")?.jsonPrimitive?.booleanOrNull?.let { next ->
            archivedFlags[sessionId] = next
        }
        val entry = sessionEntries(System.currentTimeMillis()).first { it.id == sessionId }
        return jsonResponse("""{"session":${entry.toJson()}}""")
    }

    private data class FakeSessionEntry(
        val id: String,
        val title: String,
        val project: String,
        val archived: Boolean,
        val updatedAt: Long,
        val cwd: String,
    ) {
        fun toJson(): String = """
            {
              "id": "$id",
              "title": ${JsonPrimitive(title)},
              "project": "$project",
              "archived": $archived,
              "shared": false,
              "hasMessages": true,
              "running": false,
              "updatedAt": $updatedAt,
              "cwd": "$cwd"
            }
        """.trimIndent()
    }

    private fun sessionEntries(now: Long): List<FakeSessionEntry> = listOf(
        FakeSessionEntry(
            id = PRIMARY_SESSION_ID,
            title = PRIMARY_SESSION_TITLE,
            project = "bangent",
            archived = archivedFlags[PRIMARY_SESSION_ID] == true,
            updatedAt = now - 60_000L,
            cwd = "/workspace/bangent",
        ),
        FakeSessionEntry(
            id = SECONDARY_SESSION_ID,
            title = SECONDARY_SESSION_TITLE,
            project = "android-qa",
            archived = archivedFlags[SECONDARY_SESSION_ID] == true,
            updatedAt = now - 300_000L,
            cwd = "/workspace/bangent/apps/android",
        ),
        FakeSessionEntry(
            id = ARCHIVED_SESSION_ID,
            title = ARCHIVED_SESSION_TITLE,
            project = "bangent",
            archived = archivedFlags[ARCHIVED_SESSION_ID] == true,
            updatedAt = now - 900_000L,
            cwd = "/workspace/bangent",
        ),
        FakeSessionEntry(
            id = ARCHIVED_SECONDARY_SESSION_ID,
            title = ARCHIVED_SECONDARY_SESSION_TITLE,
            project = "android-qa",
            archived = archivedFlags[ARCHIVED_SECONDARY_SESSION_ID] == true,
            updatedAt = now - 1_500_000L,
            cwd = "/workspace/bangent/apps/android",
        ),
    ) + List(extraSessions) { index ->
        FakeSessionEntry(
            id = "s-extra-$index",
            title = "SessionSync notes ${index + 1}",
            project = "bangent",
            archived = false,
            updatedAt = now - if (index < 24) index * 1_000L else 180_000L + index * 1_000L,
            cwd = "/workspace/bangent",
        )
    }

    private fun sessionsListJson(archived: Boolean): String {
        val entries = sessionEntries(System.currentTimeMillis())
        val matching = entries.filter { it.archived == archived }
        val activeCounts = entries.filterNot { it.archived }.groupingBy { it.project }.eachCount()
        val countsJson = activeCounts.entries.joinToString(",") { (k, v) -> "\"$k\":$v" }
        val archivedCount = entries.count { it.archived }
        return """
        {
          "sessions": [${matching.joinToString(",") { it.toJson() }}],
          "nextCursor": null,
          "counts": {$countsJson},
          "archivedCount": $archivedCount
        }
        """.trimIndent()
    }

    private fun archivedSnapshotJson(): String {
        val updatedAt = System.currentTimeMillis() - 900_000L
        val archived = archivedFlags[ARCHIVED_SESSION_ID] == true
        return """
        {
          "session": {
            "id": "$ARCHIVED_SESSION_ID",
            "title": ${JsonPrimitive(ARCHIVED_SESSION_TITLE)},
            "project": "bangent",
            "archived": $archived,
            "shared": false,
            "hasMessages": true,
            "running": false,
            "updatedAt": $updatedAt,
            "cwd": "/workspace/bangent"
          },
          "draft": "",
          "view": {
            "host": {"status": "ready"},
            "messages": [
              {
                "role": "user",
                "content": "Archive this checklist after verifying release hashes."
              },
              {
                "role": "assistant",
                "timestamp": 1000,
                "content": [
                  {
                    "type": "text",
                    "contentIndex": 0,
                    "text": "Release artifacts verified. You can restore this chat at any time to continue."
                  }
                ]
              }
            ],
            "turns": [{"timestamp": 1000, "durationMs": 620}],
            "state": {
              "model": {"provider": "anthropic", "id": "claude-sonnet-4", "name": "Claude Sonnet 4"},
              "thinkingLevel": "medium"
            }
          },
          "cursor": "a1:1",
          "history": {"before": null},
          "traceEpoch": "a1"
        }
        """.trimIndent()
    }

    private fun diagnosticsJson(modelRef: String): String {
        val checkedAt = System.currentTimeMillis()
        val provider = modelRef.substringBefore('/', "")
        val modelId = modelRef.substringAfter('/', "")
        val ready = provider.isNotEmpty() && modelId.isNotEmpty()
        return """
        {
          "checkedAt": $checkedAt,
          "server": {"status": "ok", "latencyMs": 2, "code": "ready"},
          "agent": {"status": "ok", "latencyMs": 11, "code": "ready"},
          "sandbox": {"status": "ok", "mode": "remote", "latencyMs": 7, "code": "remote"},
          "model": {
            "status": "${if (ready) "ready" else "needs-setup"}",
            "provider": ${if (ready) JsonPrimitive(provider) else "null"},
            "model": ${if (ready) JsonPrimitive(modelId) else "null"},
            "code": "${if (ready) "ready" else "needs-setup"}"
          }
        }
        """.trimIndent()
    }

    private fun snapshotJson(compact: Boolean = false): String {
        val updatedAt = System.currentTimeMillis() - 120_000L
        val sent = latestPrompt.get()
        val extraMessages = if (sent != null) {
            val userJson = JsonPrimitive(sent).toString()
            val replyJson = JsonPrimitive(replyText).toString()
            """,
              {
                "role": "user",
                "content": $userJson
              },
              {
                "role": "assistant",
                "timestamp": 3000,
                "content": [
                  {
                    "type": "text",
                    "contentIndex": 0,
                    "text": $replyJson
                  }
                ]
              }"""
        } else {
            ""
        }
        val cursor = if (sent != null) "e1:4" else "e1:1"
        val trace = if (compact) {
            """{"type":"toolCall","id":"call-edit-1","name":"edit","arguments":{"path":"/workspace/bangent/src/SessionSync.kt"}}"""
        } else """{"type":"traceSummary","contentIndex":0,"endIndex":2,"calls":["call-edit-1"],"thoughts":1}"""
        return """
        {
          "session": {
            "id": "$PRIMARY_SESSION_ID",
            "title": "$PRIMARY_SESSION_TITLE",
            "project": "bangent",
            "archived": ${archivedFlags[PRIMARY_SESSION_ID] == true},
            "shared": false,
            "hasMessages": true,
            "running": false,
            "updatedAt": $updatedAt,
            "cwd": "/workspace/bangent"
          },
          "draft": "",
          "view": {
            "host": {"status": "running"},
            "messages": [
              {
                "role": "user",
                "content": ${JsonPrimitive(RECENT_PROMPT)}
              },
              {
                "role": "assistant",
                "timestamp": 1000,
                "usage": {"totalTokens": 2450, "cost": {"total": 0.0042}},
                "content": [
                  $trace
                ]
              },
              {
                "role": "toolResult",
                "toolCallId": "call-edit-1",
                "toolName": "edit",
                "isError": false,
                "content": [],
                "outputDeferred": true
              },
              {
                "role": "assistant",
                "timestamp": 2000,
                "content": [
                  {
                    "type": "text",
                    "contentIndex": 0,
                    "text": "Updated `SessionSync.kt` with bounded exponential backoff（中文与代码混排验证）：\n\n| Retry | Delay | Scope |\n| :--- | :---: | ---: |\n| Attempt 1 | `1.5s` | Foreground |\n| Cap | `15s` | Bounded |\n\n```kotlin\nfun nextReconnectDelayMs(attempt: Int, initialMs: Long = 1000L, maxMs: Long = 15_000L): Long =\n    (initialMs shl attempt.coerceAtMost(4)).coerceAtMost(maxMs)\n```"
                  }
                ]
              }$extraMessages
            ],
            "turns": [{"timestamp": 1000, "durationMs": 1400}],
            "state": {
              "model": {"provider": "anthropic", "id": "claude-sonnet-4", "name": "Claude Sonnet 4"},
              "thinkingLevel": "medium"
            }
          },
          "cursor": "$cursor",
          "history": {"before": "e1:${earlierMessages.size}"},
          "traceEpoch": "e1"
        }
        """.trimIndent()
    }

    private fun savedMessages(compact: Boolean = false): List<JsonObject> = earlierMessages + AppPreferences.json.parseToJsonElement(snapshotJson(compact))
        .jsonObject.getValue("view").jsonObject.getValue("messages").jsonArray.map { it.jsonObject }

    private fun readHistory(request: RecordedRequest): MockResponse {
        request.url.queryParameter("after")?.let { return readHistoryAfter(request, it) }
        val before = request.url.queryParameter("before").orEmpty()
        val epoch = request.url.queryParameter("traceEpoch")
        val trace = request.url.queryParameter("trace")
        val compact = request.url.queryParameter("compact")
        historyRequests += HistoryRead(before, epoch, trace, compact)
        val messages = savedMessages(compact = compact == "1" && trace == null)
        val end = before.removePrefix("e1:").toIntOrNull()
        if (epoch != "e1" || end == null || end !in 1..messages.size) {
            return jsonResponse("""{"error":{"code":"stale-cursor"}}""", code = 409)
        }
        val start = (end - 16).coerceAtLeast(0)
        val next = if (start == 0) "null" else "\"e1:$start\""
        return jsonResponse("""{"before":$next,"messages":${JsonArray(messages.subList(start, end))}}""")
    }

    private fun readHistoryAfter(request: RecordedRequest, after: String): MockResponse {
        val epoch = request.url.queryParameter("traceEpoch")
        historyRequests += HistoryRead("after:$after", epoch, request.url.queryParameter("trace"), request.url.queryParameter("compact"))
        val messages = savedMessages()
        val start = after.removePrefix("e1:").toIntOrNull()
        if (epoch != "e1" || start == null || start !in 0 until messages.size) {
            return jsonResponse("""{"error":{"code":"stale-cursor"}}""", code = 409)
        }
        val end = (start + 16).coerceAtMost(messages.size)
        val next = if (end == messages.size) "null" else "\"e1:$end\""
        return jsonResponse("""{"after":$next,"messages":${JsonArray(messages.subList(start, end))}}""")
    }

    private fun searchHistory(request: RecordedRequest): MockResponse {
        if (!hasSessionCookie(request) || request.headers["x-csrf-token"] != CSRF_TOKEN) {
            return jsonResponse("""{"error":{"code":"forbidden"}}""", code = 403)
        }
        val body = parseBodyObject(request)
        val query = body?.get("query")?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
        val cursor = body?.get("cursor")?.jsonPrimitive?.contentOrNull
        if (body?.get("view")?.jsonPrimitive?.contentOrNull != "summary" || (cursor != null && cursor != SEARCH_CONTINUATION)) {
            return jsonResponse("""{"error":{"code":"invalid-body"}}""", code = 400)
        }
        searchCursors += cursor
        val messages = savedMessages()
        val start = if (cursor == null) 0 else 32
        val end = if (cursor == null) 32 else messages.size
        val hits = mutableListOf<String>()
        fun add(index: Int, slot: Int, text: String, field: String, call: String? = null) {
            if (query.isEmpty()) return
            var next = 0
            var match = 0
            while (next <= text.length - query.length) {
                val at = text.indexOf(query, next, ignoreCase = true)
                if (at < 0) break
                val tool = call?.let { ",\"toolCallId\":${JsonPrimitive(it)}" }.orEmpty()
                hits += """{"messageIndex":$index,"contentIndex":$slot,"matchIndex":${match++},"offset":$at,"length":${query.length},"field":"$field","before":"e1:${index + 1}"$tool}"""
                next = at + query.length
            }
        }
        for (index in start until end) {
            val message = messages[index]
            val content = message["content"]
            when (message["role"]?.jsonPrimitive?.contentOrNull) {
                "user" -> add(index, 0, (content as? JsonPrimitive)?.content.orEmpty(), "text")
                "assistant" -> (content as? JsonArray)?.forEach { element ->
                    val slot = element.jsonObject
                    when (slot.getValue("type").jsonPrimitive.content) {
                        "text" -> add(index, slot.getValue("contentIndex").jsonPrimitive.content.toInt(), slot.getValue("text").jsonPrimitive.content, "text")
                        "traceSummary" -> add(index, 1, "edit", "tool-name", "call-edit-1")
                    }
                }
            }
        }
        val next = if (end < messages.size) JsonPrimitive(SEARCH_CONTINUATION).toString() else "null"
        return jsonResponse("""{"hits":[${hits.joinToString(",")}],"next":$next,"traceEpoch":"e1"}""")
    }

    private fun traceDetailsJson(index: Long): String =
        """
        {
          "assistants": [
            {
              "index": $index,
              "content": [
                {"type": "thinking", "contentIndex": 0, "thinking": "Inspecting fixed retry delay in SessionSync.kt before updating backoff."},
                {"type": "toolCall", "contentIndex": 1, "id": "call-edit-1", "name": "edit", "arguments": {"path": "apps/android/app/src/main/java/dev/bangent/app/ui/chat/SessionSync.kt"}}
              ]
            }
          ],
          "next": null
        }
        """.trimIndent()

    private fun settingsJson(model: String): String =
        """
        {
          "status": "ready",
          "model": "$model",
          "models": [
            {"provider": "anthropic", "id": "claude-sonnet-4", "name": "Claude Sonnet 4", "contextWindow": 200000, "thinkingLevels": ["off", "low", "medium", "high"]},
            {"provider": "openai", "id": "gpt-5", "name": "GPT-5", "contextWindow": 200000, "thinkingLevels": ["off", "low", "medium", "high"]}
          ],
          "agentDir": "/data/agent"
        }
        """.trimIndent()

    companion object {
        const val OWNER_EMAIL = "owner@bangent.test"
        const val OWNER_PASSWORD = "correct-horse-battery"
        const val PRIMARY_SESSION_ID = "s1"
        const val SECONDARY_SESSION_ID = "s2"
        const val ARCHIVED_SESSION_ID = "s-arch-1"
        const val ARCHIVED_SECONDARY_SESSION_ID = "s-arch-2"
        const val PRIMARY_SESSION_TITLE = "SessionSync backoff & 代码评审"
        const val SECONDARY_SESSION_TITLE = "Android M3E 动效与发布门禁"
        const val ARCHIVED_SESSION_TITLE = "Release checklist · 归档发布清单"
        const val ARCHIVED_SECONDARY_SESSION_TITLE = "Legacy migration notes · 历史迁移记录"
        const val DEFAULT_REPLY = "已验证 Edge-to-edge 边距、IME 避让与系统 CJK 字体渲染。"
        const val RECENT_PROMPT = "Add bounded exponential backoff to SessionSync and verify CJK typography."
        const val OLDEST_HISTORY_MESSAGE = "Earlier notes: jitter starts at 1s, then jitter caps at 15s."
        const val SEARCH_CONTINUATION = "qa-scan-32"

        val SAMPLE_CODE_FILE = """
            package dev.bangent.app.ui.chat

            /** Computes bounded exponential reconnect delay without waking background sockets. */
            fun computeReconnectWindowMs(attempt: Int, initialMs: Long = 1000L, maxMs: Long = 15000L): Long {
                val shift = attempt.coerceIn(0, 4)
                return (initialMs shl shift).coerceAtMost(maxMs)
            }
        """.trimIndent()

        val SAMPLE_MARKDOWN_FILE = """
            ## Native Compose File Viewer

            Bangent previews project files directly in **Compose** with shared neutral paper tokens,
            horizontal code scrolling, and zero WebView flicker.

            - Supports **Markdown**, **Diff**, **Code**, and **Images**
            - 中文与 English 混排均保持 `15sp` 正文与 `>=44dp` 触控热区

            ```kotlin
            val nativeViewerReady = true
            ```
        """.trimIndent()

        val SAMPLE_DIFF_FILE = """
            --- a/FilesScreen.kt
            +++ b/FilesScreen.kt
            @@ -190,2 +190,2 @@
            -is FileContent.Html -> StaticPage(content.html)
            +is FileContent.Text -> CodeFileViewer(content)
        """.trimIndent()

        private const val TAG = "FakeBangentServer"
        private const val SESSION_TOKEN = "qa-session-token"
        private const val CSRF_TOKEN = "qa-csrf-token"

        private val PROJECTS_JSON = """
        {
          "root": "/workspace/bangent",
          "projects": [
            {"id": "bangent", "name": "bangent", "path": "/workspace/bangent"},
            {"id": "android-qa", "name": "Android QA", "path": "/workspace/bangent/apps/android"}
          ]
        }
        """.trimIndent()

        private val STATS_JSON = """
        {
          "tokens": {"input": 1800, "output": 650, "cacheRead": 12000, "cacheWrite": 0, "total": 14450},
          "cost": 0.018,
          "contextUsage": {"tokens": 38000, "contextWindow": 200000, "percent": 19.0}
        }
        """.trimIndent()

        private val CHOICES_JSON = """
        {
          "models": [
            {"provider": "anthropic", "id": "claude-sonnet-4", "name": "Claude Sonnet 4", "contextWindow": 200000, "thinkingLevels": ["off", "low", "medium", "high"], "thinkingLevel": "medium"},
            {"provider": "openai", "id": "gpt-5", "name": "GPT-5", "contextWindow": 200000, "thinkingLevels": ["off", "low", "medium", "high"], "thinkingLevel": "medium"}
          ],
          "commands": []
        }
        """.trimIndent()

        private val TOOL_RESULT_JSON = """
        {
          "content": [{"type": "text", "text": "Updated retry backoff"}],
          "details": {
            "diff": "--- a/SessionSync.kt\n+++ b/SessionSync.kt\n@@ -28,2 +28,4 @@\n-private const val RETRY_MS = 1500L\n+private const val INITIAL_RETRY_MS = 1000L\n+private const val MAX_RETRY_MS = 15000L"
          }
        }
        """.trimIndent()

        private val USAGE_REPORT_JSON = """
        {
          "timeZone": "UTC",
          "from": "2025-11-30",
          "to": "2026-12-04",
          "total": {
            "tokens": {"input": 40000, "output": 18000, "cacheRead": 160000, "cacheWrite": 0, "total": 218000},
            "cost": 4.25,
            "calls": 96
          },
          "days": [
            {"date": "2026-11-18", "tokens": {"total": 12000}, "cost": 0.28, "calls": 5},
            {"date": "2026-11-25", "tokens": {"total": 28000}, "cost": 0.64, "calls": 11},
            {"date": "2026-12-01", "tokens": {"total": 45000}, "cost": 1.05, "calls": 18},
            {"date": "2026-12-03", "tokens": {"total": 9500}, "cost": 0.19, "calls": 4},
            {"date": "2026-12-04", "tokens": {"total": 64000}, "cost": 1.42, "calls": 24}
          ],
          "models": [
            {
              "provider": "anthropic",
              "model": "claude-sonnet-4",
              "tokens": {"total": 218000},
              "cost": 4.25,
              "calls": 96
            }
          ],
          "projects": [
            {
              "project": ".",
              "tokens": {"total": 218000},
              "cost": 4.25,
              "calls": 96
            }
          ]
        }
        """.trimIndent()
    }
}
