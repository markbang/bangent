package dev.bangent.app.qa

import android.util.Log
import dev.bangent.app.data.AppPreferences
import dev.bangent.app.data.originOf
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import java.io.Closeable
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

/**
 * In-process MockWebServer3 backend implementing the Bangent HTTP + SSE contract
 * for instrumentation QA tests on a real Android emulator.
 */
internal class FakeBangentServer(
    private val healthDelayMs: Long = 0L,
    private val promptDelayMs: Long = 0L,
    private val replyText: String = DEFAULT_REPLY,
) : Closeable {
    private val server = MockWebServer()
    private val closing = AtomicBoolean(false)
    private val promptLatch = CountDownLatch(1)
    private val latestPrompt = AtomicReference<String?>(null)
    private val defaultModel = AtomicReference("anthropic/claude-sonnet-4")

    val sentPrompts = CopyOnWriteArrayList<String>()
    val authenticatedWriteCsrfSeen = AtomicBoolean(false)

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

            path == "/api/sessions" && method == "GET" ->
                jsonResponse(sessionsListJson())

            path == "/api/sessions/$PRIMARY_SESSION_ID" && method == "GET" ->
                jsonResponse(snapshotJson())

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

    private fun sessionsListJson(): String {
        val now = System.currentTimeMillis()
        val firstUpdated = now - 120_000L
        val secondUpdated = now - 900_000L
        return """
        {
          "sessions": [
            {
              "id": "$PRIMARY_SESSION_ID",
              "title": "$PRIMARY_SESSION_TITLE",
              "project": "bangent",
              "archived": false,
              "shared": false,
              "hasMessages": true,
              "running": false,
              "updatedAt": $firstUpdated,
              "cwd": "/workspace/bangent"
            },
            {
              "id": "s2",
              "title": "$SECONDARY_SESSION_TITLE",
              "project": "android-qa",
              "archived": false,
              "shared": false,
              "hasMessages": true,
              "running": false,
              "updatedAt": $secondUpdated,
              "cwd": "/workspace/bangent/apps/android"
            }
          ],
          "nextCursor": null,
          "counts": {"bangent": 1, "android-qa": 1},
          "archivedCount": 0
        }
        """.trimIndent()
    }

    private fun snapshotJson(): String {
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
        return """
        {
          "session": {
            "id": "$PRIMARY_SESSION_ID",
            "title": "$PRIMARY_SESSION_TITLE",
            "project": "bangent",
            "archived": false,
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
                "content": "Add bounded exponential backoff to SessionSync and verify CJK typography."
              },
              {
                "role": "assistant",
                "timestamp": 1000,
                "usage": {"totalTokens": 2450, "cost": {"total": 0.0042}},
                "content": [
                  {"type": "traceSummary", "contentIndex": 0, "endIndex": 2, "calls": ["call-edit-1"], "thoughts": 1}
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
          "history": {"before": null},
          "traceEpoch": "e1"
        }
        """.trimIndent()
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
          ]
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
        const val PRIMARY_SESSION_TITLE = "SessionSync backoff & 代码评审"
        const val SECONDARY_SESSION_TITLE = "Android M3E 动效与发布门禁"
        const val DEFAULT_REPLY = "已验证 Edge-to-edge 边距、IME 避让与系统 CJK 字体渲染。"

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
