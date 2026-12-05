package dev.bangent.app.ui.chat

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.ViewModelStore
import androidx.lifecycle.viewModelScope
import dev.bangent.app.AccountViewModelStores
import dev.bangent.app.R
import dev.bangent.app.data.ApiClient
import dev.bangent.app.data.AuthState
import dev.bangent.app.data.MAX_ATTACHMENTS
import dev.bangent.app.data.MAX_ATTACHMENT_BYTES
import dev.bangent.app.data.PickedFile
import dev.bangent.app.data.ReconnectBackoff
import dev.bangent.app.data.SessionSummaryDto
import dev.bangent.app.data.TraceRange
import dev.bangent.app.data.TranscriptSearchSource
import dev.bangent.app.data.pickedFileFromBytes
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.ExecutorCoroutineDispatcher
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import okhttp3.ConnectionSpec
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

@OptIn(ExperimentalCoroutinesApi::class)
class ChatViewModelTest {
    private lateinit var mainDispatcher: ExecutorCoroutineDispatcher
    private lateinit var flushScope: CoroutineScope
    private val stores = mutableListOf<ViewModelStore>()
    private val viewModelJobs = mutableListOf<Job>()
    private val servers = mutableListOf<MockWebServer>()
    private val httpClients = mutableListOf<OkHttpClient>()
    private val latches = mutableListOf<CountDownLatch>()

    @Before
    fun setUp() {
        mainDispatcher = Executors.newSingleThreadExecutor().asCoroutineDispatcher()
        flushScope = CoroutineScope(SupervisorJob() + mainDispatcher)
        Dispatchers.setMain(mainDispatcher)
    }

    @After
    fun tearDown() {
        latches.forEach { latch -> while (latch.count > 0) latch.countDown() }
        latches.clear()
        runBlocking(mainDispatcher) {
            stores.forEach { it.clear() }
            stores.clear()
        }
        httpClients.forEach { it.dispatcher.cancelAll() }
        servers.forEach { runCatching { it.close() } }
        servers.clear()
        runBlocking {
            withTimeout(5_000) {
                flushScope.coroutineContext[Job]?.cancelAndJoin()
                viewModelJobs.forEach { it.cancelAndJoin() }
                viewModelJobs.clear()
            }
        }
        httpClients.forEach { client ->
            client.dispatcher.executorService.shutdown()
            client.dispatcher.executorService.awaitTermination(5, TimeUnit.SECONDS)
            client.connectionPool.evictAll()
        }
        httpClients.clear()
        runBlocking(mainDispatcher) { yield() }
        Dispatchers.resetMain()
        mainDispatcher.close()
    }

    @Test
    fun `first-screen snapshot failure shows localized inline loadError and retry recovers with SSE`() = runBlocking {
        val snapshotShouldFail = AtomicBoolean(true)
        val sseRequests = AtomicInteger(0)
        val sseConnected = CompletableDeferred<Unit>()
        val server = startServer { request ->
            val path = request.url.encodedPath
            when {
                path == "/api/sessions/s1" && request.method == "GET" -> {
                    if (snapshotShouldFail.get()) {
                        MockResponse.Builder().code(500).body("""{"error":{"code":"boom","message":""}}""").build()
                    } else {
                        MockResponse.Builder().body(snapshotJson("s1", "Recovered chat", cursor = "e1:1")).build()
                    }
                }
                path == "/api/sessions/s1/events" -> {
                    sseRequests.incrementAndGet()
                    sseConnected.complete(Unit)
                    sseResponse("id: e1:2\ndata: {\"type\":\"agent_settled\"}\n\n")
                }
                else -> MockResponse.Builder().code(404).build()
            }
        }

        val (vm, _) = withContext(mainDispatcher) { createViewModel(server, sessionId = "s1") }
        val failed = withTimeout(5_000) {
            vm.state.first { !it.loading && it.loadError != null }
        }
        assertEquals("res:error_open_chat", failed.loadError)
        assertNull(failed.error)
        assertFalse(failed.loaded)
        assertEquals(0, sseRequests.get())

        // Retry after server recovers loads snapshot and starts SSE.
        snapshotShouldFail.set(false)
        withContext(mainDispatcher) { vm.retry() }
        val recovered = withTimeout(5_000) {
            vm.state.first { it.loaded && it.loadError == null }
        }
        assertEquals("Recovered chat", recovered.title)
        withTimeout(5_000) { sseConnected.await() }
        assertTrue(sseRequests.get() >= 1)
    }

    @Test
    fun `returning to foreground retries an initially failed snapshot automatically`() = runBlocking {
        val snapshotShouldFail = AtomicBoolean(true)
        val foreground = MutableStateFlow(true)
        val server = startServer { request ->
            when {
                request.url.encodedPath == "/api/sessions/s1" && request.method == "GET" -> if (snapshotShouldFail.get()) {
                    MockResponse.Builder().code(503).body("""{"error":{"code":"down","message":""}}""").build()
                } else {
                    MockResponse.Builder().body(snapshotJson("s1", "Back online", cursor = "e1:1")).build()
                }
                request.url.encodedPath == "/api/sessions/s1/events" -> sseResponse("data: {}\n\n")
                else -> MockResponse.Builder().code(404).build()
            }
        }

        val (vm, _) = withContext(mainDispatcher) { createViewModel(server, sessionId = "s1", foreground = foreground) }
        withTimeout(5_000) { vm.state.first { !it.loading && it.loadError != null } }

        // Deliver false on mainDispatcher first so MutableStateFlow does not conflate false -> true.
        withContext(mainDispatcher) {
            foreground.value = false
            yield()
        }
        snapshotShouldFail.set(false)
        withContext(mainDispatcher) {
            foreground.value = true
        }

        val recovered = withTimeout(5_000) { vm.state.first { it.loaded && it.loadError == null } }
        assertEquals("Back online", recovered.title)
    }

    @Test
    fun `clearing ChatViewModel after sign-out does not flush draft, while normal close flushes once`() = runBlocking {
        val savedDrafts = CopyOnWriteArrayList<String>()
        val draftSaved = CompletableDeferred<Unit>()
        val server = startServer { request ->
            when {
                (request.url.encodedPath == "/api/sessions/s1" || request.url.encodedPath == "/api/sessions/s2") &&
                    request.method == "GET" ->
                    MockResponse.Builder().body(snapshotJson(request.url.pathSegments[2], "Chat", cursor = "e1:1")).build()
                request.url.encodedPath == "/api/sessions/s1/events" || request.url.encodedPath == "/api/sessions/s2/events" ->
                    sseResponse("data: {}\n\n")
                request.url.encodedPath == "/api/sessions/s1/draft" || request.url.encodedPath == "/api/sessions/s2/draft" -> {
                    savedDrafts += request.url.encodedPath + ":" + (request.body?.utf8().orEmpty())
                    draftSaved.complete(Unit)
                    MockResponse.Builder().code(204).build()
                }
                else -> MockResponse.Builder().code(404).build()
            }
        }

        // Case 1: account signed out before onCleared -> zero PUT /draft calls.
        val accountActive = AtomicBoolean(true)
        val (signedOutVm, signedOutStore) = withContext(mainDispatcher) {
            createViewModel(
                server = server,
                sessionId = "s1",
                canFlush = { accountActive.get() },
                draftDebounceMs = 5_000L,
            )
        }
        withTimeout(5_000) { signedOutVm.state.first { it.loaded } }
        withContext(mainDispatcher) {
            signedOutVm.onDraftChange("should not leak after logout")
            accountActive.set(false)
            signedOutStore.clear()
        }
        delay(100L)
        assertTrue("expected no draft flush after sign-out, got $savedDrafts", savedDrafts.isEmpty())

        // Case 2: normal back navigation while account is active -> flushes once.
        val (activeVm, activeStore) = withContext(mainDispatcher) {
            createViewModel(
                server = server,
                sessionId = "s2",
                canFlush = { true },
                draftDebounceMs = 5_000L,
            )
        }
        withTimeout(5_000) { activeVm.state.first { it.loaded } }
        withContext(mainDispatcher) {
            activeVm.onDraftChange("keep on close")
            activeStore.clear()
        }
        withTimeout(5_000) { draftSaved.await() }
        assertEquals(1, savedDrafts.size)
        assertTrue(savedDrafts.single().contains("keep on close"))
    }

    @Test
    fun `consecutive draft save failures surface draftSaveFailed and clear once retry succeeds`() = runBlocking {
        val draftAttempts = AtomicInteger(0)
        val releaseThirdAttempt = CountDownLatch(1).also { latches += it }
        val server = startServer { request ->
            when {
                request.url.encodedPath == "/api/sessions/s1" && request.method == "GET" ->
                    MockResponse.Builder().body(snapshotJson("s1", "Chat", cursor = "e1:1")).build()
                request.url.encodedPath == "/api/sessions/s1/events" -> sseResponse("data: {}\n\n")
                request.url.encodedPath == "/api/sessions/s1/draft" -> {
                    val attempt = draftAttempts.incrementAndGet()
                    if (attempt <= 2) {
                        MockResponse.Builder().code(503).body("""{"error":{"code":"unavailable","message":"busy"}}""").build()
                    } else {
                        releaseThirdAttempt.await(5, TimeUnit.SECONDS)
                        MockResponse.Builder().code(204).build()
                    }
                }
                else -> MockResponse.Builder().code(404).build()
            }
        }

        val (vm, _) = withContext(mainDispatcher) {
            createViewModel(
                server = server,
                sessionId = "s1",
                draftDebounceMs = 20L,
                draftRetryInitialMs = 30L,
            )
        }
        withTimeout(5_000) { vm.state.first { it.loaded } }

        withContext(mainDispatcher) { vm.onDraftChange("draft under flaky network") }
        withTimeout(5_000) { vm.state.first { it.draftSaveFailed } }
        releaseThirdAttempt.countDown()
        withTimeout(5_000) { vm.state.first { !it.draftSaveFailed } }
        assertTrue(draftAttempts.get() >= 3)
    }

    @Test
    fun `AccountViewModelStores preserves ViewModels across recreation and clears only on account change or sign-out`() {
        val http = OkHttpClient.Builder().build()
        val api1 = ApiClient("http://one.example:3000/".toHttpUrl(), http, http, { null }) {}
        val api2 = ApiClient("http://two.example:3000/".toHttpUrl(), http, http, { null }) {}
        val stores = AccountViewModelStores()

        var clearedCount = 0
        val factory = object : ViewModelProvider.Factory {
            @Suppress("UNCHECKED_CAST")
            override fun <T : ViewModel> create(modelClass: Class<T>): T = ProbeViewModel { clearedCount++ } as T
        }

        stores.sync(AuthState.SignedIn("http://one.example:3000", "a@test", api1))
        val firstOwner = stores.ownerFor(api1)
        val probe1 = ViewModelProvider(firstOwner, factory)[ProbeViewModel::class.java]

        // Simulated Activity recreation while signed into the same account returns the exact same owner and ViewModel.
        val recreatedOwner = stores.ownerFor(api1)
        val probeRecreated = ViewModelProvider(recreatedOwner, factory)[ProbeViewModel::class.java]
        assertSame(firstOwner, recreatedOwner)
        assertSame(probe1, probeRecreated)
        assertEquals(0, clearedCount)

        // Switching accounts clears the previous account's store immediately.
        stores.sync(AuthState.SignedIn("http://two.example:3000", "b@test", api2))
        assertEquals(1, clearedCount)
        val secondOwner = stores.ownerFor(api2)
        assertNotSame(firstOwner, secondOwner)
        ViewModelProvider(secondOwner, factory)[ProbeViewModel::class.java]

        // Signing out clears the active account's store immediately.
        stores.sync(AuthState.Loading)
        assertEquals(2, clearedCount)
    }

    @Test
    fun `attachments support images and files, remove by index, filter oversize, and enforce max count`() = runBlocking {
        val server = startServer { request ->
            when {
                request.url.encodedPath.endsWith("/events") -> sseResponse(": open\n\n")
                else -> MockResponse.Builder()
                    .code(200)
                    .addHeader("Content-Type", "application/json")
                    .body(snapshotJson("s-att", "Attachments", cursor = null))
                    .build()
            }
        }
        val (vm, _) = createViewModel(server, "s-att")
        withTimeout(5_000) { vm.state.first { it.loaded } }

        val image = pickedFileFromBytes("pasted-image.png", "image/png", byteArrayOf(1, 2, 3, 4))
        val doc = pickedFileFromBytes("design.pdf", "application/pdf", byteArrayOf(5, 6, 7))
        val tooLarge = PickedFile("huge.bin", "application/octet-stream", MAX_ATTACHMENT_BYTES + 1L) { _, _ -> ByteArray(0) }

        vm.attach(listOf(image, tooLarge, doc))
        assertEquals(listOf("pasted-image.png", "design.pdf"), vm.state.value.attachments.map { it.name })
        assertTrue(vm.state.value.error?.contains("res:${R.string.file_too_large}") == true)
        vm.dismissError()

        vm.removeAttachment(0)
        assertEquals(listOf("design.pdf"), vm.state.value.attachments.map { it.name })

        val overflow = (1..MAX_ATTACHMENTS).map { idx ->
            pickedFileFromBytes("f$idx.txt", "text/plain", byteArrayOf(idx.toByte()))
        }
        vm.attach(overflow)
        assertEquals(listOf("design.pdf"), vm.state.value.attachments.map { it.name })
        assertEquals("plural:${R.plurals.too_many_files}:$MAX_ATTACHMENTS", vm.state.value.error)
    }

    @Test
    fun `archived snapshot loads archived state, restores optimistically with callback, and rolls back on failure`() = runBlocking {
        val failNextPatch = AtomicBoolean(true)
        val patchBodies = CopyOnWriteArrayList<String>()
        val syncedUpdates = CopyOnWriteArrayList<SessionSummaryDto>()

        val server = startServer { request ->
            val path = request.url.encodedPath
            when {
                path == "/api/sessions/s-arch" && request.method == "GET" ->
                    MockResponse.Builder().body(snapshotJson("s-arch", "Archived chat", cursor = "e1:1", archived = true)).build()
                path == "/api/sessions/s-arch/events" -> sseResponse("data: {}\n\n")
                path == "/api/sessions/s-arch" && request.method == "PATCH" -> {
                    val body = request.body?.utf8().orEmpty()
                    patchBodies += body
                    if (failNextPatch.get()) {
                        MockResponse.Builder().code(500).body("""{"error":{"code":"boom","message":""}}""").build()
                    } else {
                        val archived = body.contains("\"archived\":true")
                        MockResponse.Builder().body(
                            """{"session":{"id":"s-arch","title":"Archived chat","project":"alpha","archived":$archived,"updatedAt":900}}""",
                        ).build()
                    }
                }
                else -> MockResponse.Builder().code(404).build()
            }
        }

        val (vm, _) = withContext(mainDispatcher) {
            createViewModel(server, sessionId = "s-arch", onSessionArchived = { syncedUpdates += it })
        }
        val initial = withTimeout(5_000) { vm.state.first { it.loaded } }
        assertTrue(initial.archived)
        assertFalse(initial.archiving)

        // Failed restore rolls back archived=true and sets localized restore error.
        withContext(mainDispatcher) { vm.archive(false) }
        val rolledBack = withTimeout(5_000) { vm.state.first { !it.archiving && it.error != null } }
        assertTrue(rolledBack.archived)
        assertEquals("res:error_restore_chat", rolledBack.error)
        assertTrue(syncedUpdates.isEmpty())

        // Successful restore flips archived=false and notifies list callback.
        failNextPatch.set(false)
        withContext(mainDispatcher) {
            vm.dismissError()
            vm.archive(false)
        }
        val restored = withTimeout(5_000) { vm.state.first { !it.archiving && !it.archived } }
        assertFalse(restored.archived)
        assertNull(restored.error)
        assertEquals(1, syncedUpdates.size)
        assertFalse(syncedUpdates.single().archived)

        // Re-archiving works and notifies list callback with archived=true.
        withContext(mainDispatcher) { vm.archive(true) }
        val reArchived = withTimeout(5_000) { vm.state.first { !it.archiving && it.archived } }
        assertTrue(reArchived.archived)
        assertEquals(2, syncedUpdates.size)
        assertTrue(syncedUpdates.last().archived)
        assertEquals(3, patchBodies.size)
    }

    @Test
    fun `exportMarkdown redacts secrets and searchTranscript indexes deferred trace and tool outputs`() = runBlocking {
        val server = startServer { request ->
            val path = request.url.encodedPath
            when {
                path == "/api/sessions/s-exp" && request.method == "GET" -> MockResponse.Builder().body(
                    """
                    {
                      "session": {"id":"s-exp","title":"Diagnostics & Export","project":"alpha","cwd":"/workspace/alpha","shared":false,"archived":false},
                      "draft": "",
                      "view": {
                        "host": {"status": "ready"},
                        "messages": [
                          {"role":"user","content":"Check http://127.0.0.1:3000 with sk-proj-supersecret123456 at /workspace/alpha/secret.env"},
                          {
                            "role": "assistant",
                            "timestamp": 1000,
                            "content": [
                              {"type":"traceSummary","contentIndex":0,"endIndex":2,"calls":["call-1"],"thoughts":1}
                            ]
                          },
                          {
                            "role": "toolResult",
                            "toolCallId": "call-1",
                            "toolName": "edit",
                            "isError": false,
                            "content": [],
                            "outputDeferred": true
                          },
                          {
                            "role": "assistant",
                            "timestamp": 2000,
                            "content": [
                              {"type":"text","contentIndex":0,"text":"Updated backoff retry window."}
                            ]
                          }
                        ]
                      },
                      "cursor": "e1:3",
                      "history": {"before": null},
                      "traceEpoch": "e1"
                    }
                    """.trimIndent(),
                ).build()

                path == "/api/sessions/s-exp/events" -> sseResponse(": open\n\n")

                path == "/api/sessions/s-exp/trace" -> MockResponse.Builder().body(
                    """
                    {
                      "assistants": [
                        {
                          "index": 1,
                          "content": [
                            {"type":"thinking","contentIndex":0,"thinking":"Inspecting RetryPolicy before edit."},
                            {"type":"toolCall","contentIndex":1,"id":"call-1","name":"edit","arguments":{"path":"src/SessionSync.kt"}}
                          ]
                        }
                      ]
                    }
                    """.trimIndent(),
                ).build()

                path == "/api/sessions/s-exp/tool-result" && request.url.queryParameter("call") == "call-1" -> MockResponse.Builder().body(
                    """
                    {
                      "content": [{"type":"text","text":"Applied diff"}],
                      "details": {"diff": "--- a/SessionSync.kt\n+++ b/SessionSync.kt\n@@ -1,1 +1,1 @@\n-val oldRetry = 1000L\n+val boundedRetry = 15000L"}
                    }
                    """.trimIndent(),
                ).build()

                else -> MockResponse.Builder().code(404).build()
            }
        }

        val (vm, _) = withContext(mainDispatcher) { createViewModel(server, sessionId = "s-exp") }
        withTimeout(5_000) { vm.state.first { it.loaded } }

        val exported = vm.exportMarkdown()
        assertEquals("diagnostics-export.md", vm.exportMarkdownFilename())
        assertTrue(exported.startsWith("# Diagnostics & Export\n"))
        assertTrue(exported.contains("Updated backoff retry window."))
        assertFalse(exported.contains("sk-proj-supersecret123456"))
        assertFalse(exported.contains("http://127.0.0.1:3000"))
        assertFalse(exported.contains("/workspace/alpha/secret.env"))
        assertTrue(exported.contains("[redacted]"))
        assertTrue(exported.contains("[redacted-url]"))
        assertTrue(exported.contains("[redacted-path]"))

        // Before loading deferred trace/tool result, inline matches and deferred tool name are searchable.
        val beforeLoad = vm.searchTranscript("edit")
        assertEquals("1 / 1", beforeLoad.counterText)
        assertEquals(TranscriptSearchSource.ToolName, beforeLoad.activeMatch?.source)
        assertTrue(beforeLoad.activeMatch?.expand?.expandTrace == true)

        // After loading trace + tool output, thinking, target path, and diff lines become searchable too.
        val traceLoaded = vm.loadTrace("e1", TraceRange(1, 2))
        assertTrue(traceLoaded != null && traceLoaded.isNotEmpty())
        val toolLoaded = vm.loadToolResult("call-1")
        assertTrue(toolLoaded?.diff?.contains("boundedRetry") == true)

        val diffMatch = vm.searchTranscript("boundedRetry")
        assertEquals("1 / 1", diffMatch.counterText)
        assertEquals(TranscriptSearchSource.Diff, diffMatch.activeMatch?.source)
        assertTrue(diffMatch.activeMatch?.expand?.expandTrace == true)
        assertTrue(diffMatch.activeMatch?.expand?.expandStep == true)

        val thoughtMatch = vm.searchTranscript("RetryPolicy")
        assertEquals("1 / 1", thoughtMatch.counterText)
        assertEquals(TranscriptSearchSource.Thinking, thoughtMatch.activeMatch?.source)
    }

    private fun snapshotJson(id: String, title: String, cursor: String?, archived: Boolean = false): String = """{
        "session":{"id":"$id","title":"$title","project":"alpha","cwd":"/workspace/alpha","shared":false,"archived":$archived},
        "draft":"",
        "view":{"host":{"status":"ready"},"messages":[{"role":"user","content":"hello"}]},
        "cursor":${if (cursor == null) "null" else "\"$cursor\""},
        "history":{"before":null}
    }"""

    private fun sseResponse(payload: String): MockResponse {
        val bytes = payload.toByteArray(Charsets.UTF_8).size.toLong().coerceAtLeast(1L)
        return MockResponse.Builder()
            .addHeader("Content-Type", "text/event-stream")
            .body(payload + " ".repeat(bytes.toInt()))
            .throttleBody(bytes, 8, TimeUnit.SECONDS)
            .build()
    }

    private fun startServer(handler: (RecordedRequest) -> MockResponse): MockWebServer =
        MockWebServer().apply {
            dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse = handler(request)
            }
            start()
            servers += this
        }

    private fun createViewModel(
        server: MockWebServer,
        sessionId: String,
        foreground: MutableStateFlow<Boolean> = MutableStateFlow(true),
        canFlush: () -> Boolean = { true },
        draftDebounceMs: Long = 50L,
        draftRetryInitialMs: Long = 50L,
        onSessionArchived: (SessionSummaryDto) -> Unit = {},
    ): Pair<ChatViewModel, ViewModelStore> {
        val http = OkHttpClient.Builder().connectionSpecs(listOf(ConnectionSpec.CLEARTEXT)).build().also { httpClients += it }
        val api = ApiClient(server.url("/"), http, http, { "csrf" }) {}
        val store = ViewModelStore().also { stores += it }
        val factory = object : ViewModelProvider.Factory {
            @Suppress("UNCHECKED_CAST")
            override fun <T : ViewModel> create(modelClass: Class<T>): T = ChatViewModel(
                api = api,
                sessionId = sessionId,
                flushScope = flushScope,
                foreground = foreground,
                canFlush = canFlush,
                text = { id, _ ->
                    when (id) {
                        R.string.error_open_chat -> "res:error_open_chat"
                        R.string.error_archive_chat -> "res:error_archive_chat"
                        R.string.error_restore_chat -> "res:error_restore_chat"
                        R.string.error_unreachable -> "res:unreachable"
                        R.string.session_expired -> "res:session_expired"
                        R.string.error_not_found -> "res:error_not_found"
                        else -> "res:$id"
                    }
                },
                plural = { id, count -> "plural:$id:$count" },
                backoffFactory = { ReconnectBackoff(initialMs = 50L, maxMs = 200L, jitterRatio = 0.0) },
                draftDebounceMs = draftDebounceMs,
                draftRetryInitialMs = draftRetryInitialMs,
                onSessionArchived = onSessionArchived,
            ) as T
        }
        val vm = ViewModelProvider(store, factory)[ChatViewModel::class.java]
        vm.viewModelScope.coroutineContext[Job]?.let { viewModelJobs += it }
        return vm to store
    }

    private class ProbeViewModel(private val onClear: () -> Unit) : ViewModel() {
        override fun onCleared() {
            onClear()
        }
    }
}
