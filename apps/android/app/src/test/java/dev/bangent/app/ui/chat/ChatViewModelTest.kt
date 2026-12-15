package dev.bangent.app.ui.chat

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.ViewModelStore
import androidx.lifecycle.viewModelScope
import dev.bangent.app.AccountViewModelStores
import dev.bangent.app.R
import dev.bangent.app.data.ApiClient
import dev.bangent.app.data.AppPreferences
import dev.bangent.app.data.AuthState
import dev.bangent.app.data.AttachmentPick
import dev.bangent.app.data.BashBody
import dev.bangent.app.data.Block
import dev.bangent.app.data.DraftBody
import dev.bangent.app.data.PromptBody
import dev.bangent.app.data.MAX_ATTACHMENTS
import dev.bangent.app.data.MAX_ATTACHMENT_BYTES
import dev.bangent.app.data.PickedFile
import dev.bangent.app.data.ReconnectBackoff
import dev.bangent.app.data.SessionSummaryDto
import dev.bangent.app.data.HistoryProblem
import dev.bangent.app.data.HistorySelection
import dev.bangent.app.data.MarkdownExportLabels
import dev.bangent.app.data.MarkdownRead
import dev.bangent.app.data.SearchPhase
import dev.bangent.app.data.Transcript
import dev.bangent.app.data.hit
import dev.bangent.app.data.jsonAnswer
import dev.bangent.app.data.page
import dev.bangent.app.data.quoted
import dev.bangent.app.data.searchBatch
import dev.bangent.app.data.snapshot
import dev.bangent.app.data.user
import dev.bangent.app.data.inspectAttachment
import dev.bangent.app.data.pickedFileFromBytes
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.ExecutorCoroutineDispatcher
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.launch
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
import mockwebserver3.SocketEffect
import okhttp3.Call
import okhttp3.ConnectionSpec
import okhttp3.EventListener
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
import java.io.ByteArrayInputStream
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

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
    fun `picker pending preserves edits and removal, then a lost acknowledgement retries the same attachment and id`() = runBlocking {
        val gate = CompletableDeferred<Unit>()
        val posted = CopyOnWriteArrayList<PromptBody>()
        val chunks = CopyOnWriteArrayList<String>()
        val uploads = AtomicInteger()
        val server = startServer { request ->
            when (request.url.encodedPath) {
                "/api/sessions/s1" -> MockResponse.Builder().body(deliverySnapshot("s1")).build()
                "/api/sessions/s1/draft" -> MockResponse.Builder().code(204).build()
                "/api/sessions/s1/attachments/uploads" -> {
                    uploads.incrementAndGet()
                    MockResponse.Builder().body("""{"upload":{"id":"u1","size":5}}""").build()
                }
                "/api/sessions/s1/attachments/uploads/u1" -> {
                    chunks += request.body!!.utf8()
                    MockResponse.Builder().body("""{"offset":5,"attachment":{"id":"a1"}}""").build()
                }
                "/api/sessions/s1/prompt" -> {
                    posted += promptBody(request)
                    if (posted.size == 1) MockResponse.Builder().onResponseStart(SocketEffect.CloseSocket()).build()
                    else MockResponse.Builder().body("""{"disposition":"started"}""").build()
                }
                else -> MockResponse.Builder().code(404).build()
            }
        }
        val (vm, _) = withContext(mainDispatcher) { createViewModel(server, "s1", foreground = MutableStateFlow(false)) }
        withTimeout(5_000) { vm.state.first { it.loaded } }
        withContext(mainDispatcher) {
            vm.attach(listOf(pickedFileFromBytes("old.txt", "text/plain", byteArrayOf(1))))
            vm.addPickedAttachments(1) {
                gate.await()
                inspectAttachment(1, { "new.txt" }, { "text/plain" }, open = { ByteArrayInputStream("hello".encodeToByteArray()) })
            }
            assertTrue(vm.state.value.addingAttachments)
            vm.removeAttachment(0)
            vm.onDraftChange("!echo blocked while selecting")
            vm.send()
            vm.onDraftChange("edited while selecting")
            vm.send()
            vm.send("followUp")
            assertFalse(vm.state.value.sending)
        }
        gate.complete(Unit)
        val ready = withTimeout(5_000) { vm.state.first { !it.addingAttachments } }
        assertEquals("edited while selecting", ready.draft)
        assertEquals(listOf("new.txt"), ready.attachments.map { it.name })
        assertFalse(ready.sending)
        assertTrue(posted.isEmpty())
        withContext(mainDispatcher) { vm.send("followUp") }
        val delivered = withTimeout(5_000) { vm.state.first { it.draft.isEmpty() && !it.sending } }
        assertNull(delivered.error)
        assertTrue(delivered.attachments.isEmpty())
        assertEquals(1, uploads.get())
        assertEquals(listOf("hello"), chunks)
        assertEquals(2, posted.size)
        assertEquals(posted[0], posted[1])
        assertTrue(!posted[0].requestId.isNullOrBlank())
        assertEquals("edited while selecting", posted[0].text)
        assertEquals("followUp", posted[0].behavior)
        assertEquals(listOf("a1"), posted[0].attachments)
    }

    @Test
    fun `cancel frees the composer, bounds stuck picks and ignores late results`() = runBlocking {
        val posted = CopyOnWriteArrayList<PromptBody>()
        val server = startServer { request ->
            when {
                request.method == "DELETE" -> MockResponse.Builder().code(204).build()
                request.url.encodedPath.endsWith("/draft") -> MockResponse.Builder().code(204).build()
                request.url.encodedPath.endsWith("/prompt") -> {
                    posted += promptBody(request)
                    MockResponse.Builder().body("""{"disposition":"started"}""").build()
                }
                else -> MockResponse.Builder().body(deliverySnapshot(request.url.pathSegments.last())).build()
            }
        }
        val (vm, _) = withContext(mainDispatcher) { createViewModel(server, "s1", foreground = MutableStateFlow(false)) }
        withTimeout(5_000) { vm.state.first { it.loaded } }
        fun file(name: String) = pickedFileFromBytes(name, "text/plain", byteArrayOf(1))
        val started = List(4) { CompletableDeferred<Unit>() }
        val release = List(4) { CompletableDeferred<Unit>() }
        suspend fun held(index: Int) = withContext(NonCancellable) {
            started[index].complete(Unit)
            release[index].await()
            AttachmentPick.Ready(file("held-$index.txt"))
        }
        try {
            withContext(mainDispatcher) {
                vm.attach(listOf(file("original.txt")))
                vm.onDraftChange("first draft")
                vm.addPickedAttachments(2) { if (it == 0) AttachmentPick.Ready(file("partial.txt")) else held(0) }
            }
            withTimeout(5_000) { started[0].await() }
            withContext(mainDispatcher) {
                vm.onDraftChange("edited while adding")
                vm.cancelAttachmentPick()
                val canceled = vm.state.value
                assertFalse(canceled.addingAttachments)
                assertFalse(canceled.sending)
                assertEquals("edited while adding", canceled.draft)
                assertEquals(listOf("original.txt"), canceled.attachments.map { it.name })
                assertTrue(canceled.attachmentMessages.isEmpty())
                assertNull(canceled.error)
                assertTrue(posted.isEmpty())
                vm.addPickedAttachments(1) { held(1) }
            }
            withTimeout(5_000) { started[1].await() }
            withContext(mainDispatcher) {
                vm.cancelAttachmentPick()
                repeat(5) {
                    vm.addPickedAttachments(1) { error("must not launch or queue another read") }
                    vm.cancelAttachmentPick()
                    assertFalse(vm.state.value.addingAttachments)
                    assertEquals(listOf("res:${R.string.attachment_pick_busy}"), vm.state.value.attachmentMessages)
                }
                vm.removeAttachment(0)
                vm.send()
            }
            withTimeout(5_000) { vm.state.first { it.draft.isEmpty() && !it.sending } }
            assertEquals(listOf("edited while adding"), posted.map { it.text })
            withContext(mainDispatcher) {
                release[0].complete(Unit)
                yield()
                vm.onDraftChange("next draft")
                vm.addPickedAttachments(1) { held(2) }
            }
            withTimeout(5_000) { started[2].await() }
            withContext(mainDispatcher) {
                release[1].complete(Unit)
                yield()
                assertTrue(vm.state.value.addingAttachments)
                assertTrue(vm.state.value.attachments.isEmpty())
                release[2].complete(Unit)
            }
            val next = withTimeout(5_000) { vm.state.first { !it.addingAttachments } }
            assertEquals(listOf("held-2.txt"), next.attachments.map { it.name })
            assertEquals("next draft", next.draft)
            assertTrue(next.attachmentMessages.isEmpty())

            withContext(mainDispatcher) { vm.addPickedAttachments(1) { held(3) } }
            withTimeout(5_000) { started[3].await() }
            withContext(mainDispatcher) { vm.delete() }
            withTimeout(5_000) { vm.state.first { it.deleted } }
            withContext(mainDispatcher) {
                release[3].complete(Unit)
                yield()
                assertFalse(vm.state.value.addingAttachments)
                assertEquals(listOf("held-2.txt"), vm.state.value.attachments.map { it.name })
                assertEquals(1, posted.size)
            }
        } finally {
            release.forEach { it.complete(Unit) }
        }
    }

    @Test
    fun `picker keeps valid files and the draft, identifies mixed failures, and allows retry after removal`() = runBlocking {
        val server = startServer { request ->
            if (request.url.encodedPath.endsWith("/draft")) MockResponse.Builder().code(204).build()
            else MockResponse.Builder().body(deliverySnapshot("s1")).build()
        }
        val (vm, _) = withContext(mainDispatcher) { createViewModel(server, "s1", foreground = MutableStateFlow(false)) }
        withTimeout(5_000) { vm.state.first { it.loaded } }
        fun file(name: String) = pickedFileFromBytes(name, "text/plain", byteArrayOf(4))
        withContext(mainDispatcher) {
            vm.onDraftChange("keep this draft")
            vm.attach(List(MAX_ATTACHMENTS - 1) { file("old-$it") })
            vm.addPickedAttachments(4) { index ->
                when (index) {
                    0 -> AttachmentPick.Unreadable(1, "unreadable.txt")
                    1 -> AttachmentPick.TooLarge(2, null)
                    2 -> AttachmentPick.Ready(file("good.txt"))
                    else -> error("must not read beyond remaining capacity")
                }
            }
        }
        val mixed = withTimeout(5_000) { vm.state.first { it.attachmentMessages.size == 3 } }
        assertEquals(MAX_ATTACHMENTS, mixed.attachments.size)
        assertEquals("old-0", mixed.attachments.first().name)
        assertEquals("good.txt", mixed.attachments.last().name)
        assertEquals("keep this draft", mixed.draft)
        assertEquals(listOf(
            "res:${R.string.attachment_pick_unreadable}:unreadable.txt",
            "res:${R.string.attachment_pick_too_large}:res:${R.string.attachment_pick_item}:2, 10",
            "res:${R.string.attachment_pick_count}:1, $MAX_ATTACHMENTS",
        ), mixed.attachmentMessages)
        withContext(mainDispatcher) {
            vm.addPickedAttachments(0) { error("canceled system picker") }
            assertEquals(mixed, vm.state.value)
            vm.removeAttachment(0)
            vm.addPickedAttachments(1) { AttachmentPick.Ready(file("retried.txt")) }
        }
        val recovered = withTimeout(5_000) { vm.state.first { it.attachments.lastOrNull()?.name == "retried.txt" } }
        assertEquals(MAX_ATTACHMENTS, recovered.attachments.size)
        assertTrue(recovered.attachmentMessages.isEmpty())
        assertEquals("keep this draft", recovered.draft)
    }

    @Test
    fun `a canceled picker never applies a partial batch and a late provider cannot apply to a closed chat or old account`() = runBlocking {
        val server = startServer { request -> MockResponse.Builder().body(deliverySnapshot(request.url.pathSegments.last())).build() }
        val activeAccount = AtomicBoolean(true)
        val (vm, store) = withContext(mainDispatcher) {
            createViewModel(server, "s1", foreground = MutableStateFlow(false), canFlush = activeAccount::get)
        }
        val (other, _) = withContext(mainDispatcher) { createViewModel(server, "s2", foreground = MutableStateFlow(false)) }
        withTimeout(5_000) { vm.state.first { it.loaded }; other.state.first { it.loaded } }
        val file = pickedFileFromBytes("late", "text/plain", byteArrayOf(1))
        val canceled = CompletableDeferred<Unit>()
        withContext(mainDispatcher) {
            vm.addPickedAttachments(2) {
                if (it == 0) AttachmentPick.Ready(file)
                else {
                    canceled.complete(Unit)
                    throw CancellationException()
                }
            }
        }
        withTimeout(5_000) { canceled.await(); vm.state.first { !it.addingAttachments } }
        assertTrue(vm.state.value.attachments.isEmpty())
        assertTrue(vm.state.value.attachmentMessages.isEmpty())
        val firstGate = CompletableDeferred<Unit>()
        withContext(mainDispatcher) {
            vm.addPickedAttachments(1) { firstGate.await(); AttachmentPick.Ready(file) }
            activeAccount.set(false)
        }
        firstGate.complete(Unit)
        withTimeout(5_000) { vm.state.first { !it.addingAttachments } }
        assertTrue(vm.state.value.attachments.isEmpty())

        val started = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        val finished = CompletableDeferred<Unit>()
        activeAccount.set(true)
        withContext(mainDispatcher) {
            vm.addPickedAttachments(1) {
                withContext(NonCancellable) { started.complete(Unit); release.await(); finished.complete(Unit) }
                AttachmentPick.Ready(file)
            }
        }
        withTimeout(5_000) { started.await() }
        withContext(mainDispatcher) { store.clear() }
        release.complete(Unit)
        withTimeout(5_000) { finished.await(); vm.state.first { !it.addingAttachments } }
        assertTrue(vm.state.value.attachments.isEmpty())
        assertTrue(other.state.value.attachments.isEmpty())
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
        withTimeout(5_000) { while (syncedUpdates.size < 1) delay(10) }
        assertEquals(1, syncedUpdates.size)
        assertFalse(syncedUpdates.single().archived)

        // Re-archiving works and notifies list callback with archived=true.
        withContext(mainDispatcher) { vm.archive(true) }
        val reArchived = withTimeout(5_000) { vm.state.first { !it.archiving && it.archived } }
        assertTrue(reArchived.archived)
        withTimeout(5_000) { while (syncedUpdates.size < 2) delay(10) }
        assertEquals(2, syncedUpdates.size)
        assertTrue(syncedUpdates.last().archived)
        assertEquals(3, patchBodies.size)
    }

    @Test
    fun `first screen does not backfill and earlier action requests one versioned page at a time`() = runBlocking {
        val history = CopyOnWriteArrayList<Pair<String?, String?>>()
        val server = startServer { request ->
            when (request.url.encodedPath) {
                "/api/sessions/thread" -> jsonAnswer(snapshot(user("recent"), before = "hist-a:4"))
                "/api/sessions/thread/events" -> sseResponse(": open\n\n")
                "/api/sessions/thread/history" -> {
                    val before = request.url.queryParameter("before")
                    history += before to request.url.queryParameter("traceEpoch")
                    when (history.size) {
                        1 -> jsonAnswer("{}", 502)
                        2 -> jsonAnswer(page("hist-a:2", user("middle one"), user("middle two")))
                        else -> jsonAnswer(page(null, user("first"), user("second")))
                    }
                }
                else -> jsonAnswer("{}", 404)
            }
        }
        val (vm, _) = withContext(mainDispatcher) { createViewModel(server, "thread") }
        withTimeout(5_000) { vm.state.first { it.loaded } }
        delay(600)
        assertTrue(history.isEmpty())
        withContext(mainDispatcher) { vm.loadEarlier() }
        withTimeout(5_000) { vm.state.first { it.earlier == EarlierHistory.Failed } }
        withContext(mainDispatcher) { vm.loadEarlier(); vm.loadEarlier() }
        val prepended = withTimeout(5_000) { vm.state.first { it.historyBefore == "hist-a:2" } }
        assertEquals(3, prepended.view.messages.size)
        delay(350)
        assertEquals(listOf("hist-a:4" to "hist-a", "hist-a:4" to "hist-a"), history)
        withContext(mainDispatcher) { vm.loadEarlier() }
        val oldest = withTimeout(5_000) { vm.state.first { it.historyBefore == null } }
        assertEquals(5, oldest.view.messages.size)
        assertEquals("hist-a:2" to "hist-a", history.last())
    }

    @Test
    fun `saved selection does not splice the live view and replacement rejects an already read export`() = runBlocking {
        val version = AtomicBoolean(false)
        val compactStale = AtomicBoolean(false)
        val historyReads = CopyOnWriteArrayList<String?>()
        val oldHit = hit(0, offset = 6)
        val server = startServer { request ->
            when (request.url.encodedPath) {
                "/api/sessions/thread" -> {
                    val compact = request.url.queryParameter("trace") != "summary" && request.url.queryParameter("compact") == "1"
                    val epoch = if (version.get()) "hist-b" else "hist-a"
                    val before = if (compact && !compactStale.get()) null else if (compact) "host-a:2" else "$epoch:4"
                    jsonAnswer(snapshot(user("recent"), before = before, epoch = epoch))
                }
                "/api/sessions/thread/search" -> jsonAnswer(searchBatch(oldHit))
                "/api/sessions/thread/history" -> {
                    historyReads += request.url.queryParameter("before")
                    if (request.url.queryParameter("compact") == "1") jsonAnswer("""{"error":{"code":"stale-cursor"}}""", 409)
                    else jsonAnswer(page(null, user("older needle")))
                }
                else -> jsonAnswer("{}", 404)
            }
        }
        val (vm, _) = withContext(mainDispatcher) { createViewModel(server, "thread", foreground = MutableStateFlow(false)) }
        withTimeout(5_000) { vm.state.first { it.loaded } }
        val (revision, ready) = withContext(mainDispatcher) {
            vm.historyRevision to (vm.readMarkdown(MarkdownExportLabels()) as MarkdownRead.Complete)
        }
        assertTrue(withContext(mainDispatcher) { vm.canDeliverMarkdown(revision, ready) })
        withContext(mainDispatcher) { vm.onDraftChange("local draft"); vm.historySearch.changeQuery("needle") }
        withTimeout(5_000) { vm.historySearch.state.first { it.hits.isNotEmpty() } }
        withContext(mainDispatcher) { vm.historySearch.select(oldHit) }
        val located = withTimeout(5_000) { vm.historySearch.state.first { it.selection is HistorySelection.Located } }
        assertEquals("older needle", (located.selection as HistorySelection.Located).location.focus.sourceText)
        assertEquals(1, vm.state.value.view.messages.size)
        assertEquals("hist-a:4", vm.state.value.historyBefore)
        assertEquals(listOf("hist-a:1"), historyReads)
        version.set(true)
        withContext(mainDispatcher) { vm.refresh() }
        withTimeout(5_000) { vm.historySearch.state.first { it.phase == SearchPhase.Retry } }
        assertEquals("local draft", vm.state.value.draft)
        assertFalse(withContext(mainDispatcher) { vm.canDeliverMarkdown(revision, ready) })
        compactStale.set(true)
        val failed = withContext(mainDispatcher) { vm.readMarkdown(MarkdownExportLabels()) }
        assertEquals(MarkdownRead.Failed(HistoryProblem.Changed), failed)
    }

    @Test
    fun `a lost acknowledgement is sent again with the same id, and the answer clears the draft`() = runBlocking {
        val posted = CopyOnWriteArrayList<PromptBody>()
        val drafts = CompletableDeferred<String>()
        val server = startServer { request ->
            when (request.url.encodedPath) {
                "/api/sessions/s1" -> MockResponse.Builder().body(deliverySnapshot("s1")).build()
                "/api/sessions/s1/prompt" -> {
                    posted += promptBody(request)
                    if (posted.size == 1) MockResponse.Builder().onResponseStart(SocketEffect.CloseSocket()).build()
                    else MockResponse.Builder().body("""{"disposition":"started"}""").build()
                }
                "/api/sessions/s1/draft" -> {
                    drafts.complete(request.body!!.utf8())
                    MockResponse.Builder().code(204).build()
                }
                else -> MockResponse.Builder().code(404).build()
            }
        }
        val (vm, _) = withContext(mainDispatcher) { createViewModel(server, "s1", foreground = MutableStateFlow(false)) }
        withTimeout(5_000) { vm.state.first { it.loaded } }
        withContext(mainDispatcher) { vm.send() }
        val delivered = withTimeout(5_000) { vm.state.first { it.draft.isEmpty() && !it.sending } }
        assertNull(delivered.error)
        assertEquals(2, posted.size)
        assertEquals(posted[0], posted[1])
        val draftBody = withTimeout(5_000) { drafts.await() }
        assertEquals("", AppPreferences.json.decodeFromString<Map<String, String>>(draftBody)["draft"])
    }

    @Test
    fun `a receipt on reconnect after the attempts ran out clears the old draft and their error`() = runBlocking {
        val foreground = MutableStateFlow(false)
        val sent = CompletableDeferred<PromptBody>()
        val posts = AtomicInteger(0)
        val snapshots = AtomicInteger(0)
        val server = startServer { request ->
            when (request.url.encodedPath) {
                "/api/sessions/s1" -> {
                    snapshots.incrementAndGet()
                    MockResponse.Builder().body(deliverySnapshot("s1")).build()
                }
                "/api/sessions/s1/prompt" -> {
                    if (posts.incrementAndGet() == 1) sent.complete(promptBody(request))
                    ambiguousResponse()
                }
                "/api/sessions/s1/events" -> sseResponse(receipt(requireNotNull(runBlocking { sent.await() }.requestId)))
                "/api/sessions/s1/draft" -> MockResponse.Builder().code(204).build()
                else -> MockResponse.Builder().code(404).build()
            }
        }
        val (vm, _) = withContext(mainDispatcher) { createViewModel(server, "s1", foreground = foreground) }
        withTimeout(5_000) { vm.state.first { it.loaded } }
        withContext(mainDispatcher) { vm.send() }
        val undelivered = withTimeout(5_000) { vm.state.first { !it.sending && it.error != null } }
        assertEquals("old prompt", undelivered.draft)
        assertEquals(5, posts.get())

        withContext(mainDispatcher) { foreground.value = true }
        val delivered = withTimeout(5_000) { vm.state.first { it.draft.isEmpty() } }
        assertNull(delivered.error)
        assertEquals(1, snapshots.get())
        assertEquals(5, posts.get())
    }

    @Test
    fun `a receipt before HTTP completes preserves new typing and a newly picked file`() = runBlocking {
        val foreground = MutableStateFlow(false)
        val posted = CompletableDeferred<PromptBody>()
        val release = CountDownLatch(1).also { latches += it }
        val responded = CompletableDeferred<Unit>()
        val server = startServer { request ->
            when (request.url.encodedPath) {
                "/api/sessions/s1" -> MockResponse.Builder().body(deliverySnapshot("s1")).build()
                "/api/sessions/s1/prompt" -> {
                    posted.complete(promptBody(request))
                    check(release.await(8, TimeUnit.SECONDS))
                    responded.complete(Unit)
                    ambiguousResponse()
                }
                "/api/sessions/s1/events" -> sseResponse(receipt(requireNotNull(runBlocking { posted.await() }.requestId)))
                "/api/sessions/s1/draft" -> MockResponse.Builder().code(204).build()
                else -> MockResponse.Builder().code(404).build()
            }
        }
        val (vm, _) = withContext(mainDispatcher) { createViewModel(server, "s1", foreground = foreground) }
        withTimeout(5_000) { vm.state.first { it.loaded } }
        withContext(mainDispatcher) { vm.send() }
        withTimeout(5_000) { posted.await() }
        val file = pickedFileFromBytes("new.txt", "text/plain", byteArrayOf(1))
        withContext(mainDispatcher) {
            vm.onDraftChange("new draft")
            vm.attach(listOf(file))
            foreground.value = true
        }
        val delivered = withTimeout(5_000) { vm.state.first { !it.sending } }
        assertEquals("new draft", delivered.draft)
        assertEquals(listOf(file), delivered.attachments)
        assertFalse(responded.isCompleted)
        release.countDown()
        withTimeout(5_000) { responded.await() }
        withContext(mainDispatcher) { yield() }
        assertEquals("new draft", vm.state.value.draft)
        assertEquals(listOf(file), vm.state.value.attachments)
        assertNull(vm.state.value.error)
    }

    @Test
    fun reopeningAfterLostAcknowledgementsNeverRestoresTheAcceptedFirstDraft() = runBlocking {
        val draft = "FirstLetter23"
        val saved = AtomicReference("")
        val posted = CopyOnWriteArrayList<PromptBody>()
        val accepted = CompletableDeferred<Unit>()
        val listening = Channel<Unit>(Channel.UNLIMITED)
        val release = CountDownLatch(1).also { latches += it }
        val server = startServer { request ->
            when (request.url.encodedPath) {
                "/api/sessions/first" -> {
                    val prompt = posted.firstOrNull()
                    val messages = if (prompt == null) "" else """${user(prompt.text)},
                        {"role":"assistant","stopReason":"stop","content":[{"type":"text","text":"ack: FirstLetter23"}]}"""
                    jsonAnswer("""{
                        "session":{"id":"first","title":"Chat","hasMessages":${prompt != null}},
                        "draft":${quoted(saved.get())},"cursor":"e1:${if (prompt == null) 1 else 3}",
                        "view":{"host":{"status":"ready"},"messages":[$messages],
                            "promptReceipts":[${prompt?.let { quoted(it.requestId) }.orEmpty()}]}
                    }""")
                }
                "/api/sessions/first/draft" -> {
                    saved.set(AppPreferences.json.decodeFromString<DraftBody>(request.body!!.utf8()).draft)
                    MockResponse.Builder().code(204).build()
                }
                "/api/sessions/first/events" -> {
                    listening.trySend(Unit)
                    release.await()
                    val id = posted.firstOrNull()?.requestId
                    val event = if (request.headers["last-event-id"] == "e1:1" && id != null) receipt(id) else ": idle\n\n"
                    MockResponse.Builder().addHeader("Content-Type", "text/event-stream").body(event).build()
                }
                "/api/sessions/first/prompt" -> {
                    posted += promptBody(request)
                    accepted.complete(Unit)
                    release.await()
                    jsonAnswer("""{"disposition":"started"}""", 202)
                }
                else -> jsonAnswer("{}", 404)
            }
        }
        val writes = CopyOnWriteArrayList<String>()
        val http = newHttpClient(object : EventListener() {
            override fun callStart(call: Call) {
                val request = call.request()
                if (request.method != "GET") writes += "${request.method} ${request.url.encodedPath}"
            }
        })
        // The response callback has resumed the VM when OkHttp goes idle. Keep the held SSE off this dispatcher.
        val idle = Channel<Unit>(Channel.UNLIMITED)
        http.dispatcher.idleCallback = Runnable { idle.trySend(Unit) }
        val api = ApiClient(server.url("/"), http, newHttpClient(), { "csrf" }) {}
        fun open() = createViewModel(server, "first", api = api, draftDebounceMs = 0)
        suspend fun leave(vm: ChatViewModel, store: ViewModelStore) {
            val job = requireNotNull(vm.viewModelScope.coroutineContext[Job])
            withContext(mainDispatcher) { store.clear() }
            withTimeout(5_000) {
                job.join()
                requireNotNull(flushScope.coroutineContext[Job]).children.toList().joinAll()
            }
        }

        val (first, firstStore) = withContext(mainDispatcher) { open() }
        withTimeout(5_000) { listening.receive(); idle.receive() }
        assertFalse(first.state.value.hasMessages)
        withContext(mainDispatcher) { first.onDraftChange(draft) }
        withTimeout(5_000) { idle.receive() }
        assertEquals(draft, saved.get())
        withContext(mainDispatcher) { first.send() }
        withTimeout(5_000) { accepted.await() }
        val id = requireNotNull(posted.single().requestId)
        assertEquals(PromptBody(text = draft, requestId = id, timeZone = java.time.ZoneId.systemDefault().id), posted.single())
        assertTrue(first.state.value.sending)
        assertTrue(first.state.value.view.promptReceipts.isEmpty())
        leave(first, firstStore)

        val draftsOnReopen = mutableListOf<List<String>>()
        repeat(2) {
            val drafts = mutableListOf<String>()
            val (vm, store) = withContext(mainDispatcher) {
                open().also { (vm, _) ->
                    // Subscribe before the snapshot can resume and observe even a draft cleared in the same main turn.
                    vm.viewModelScope.launch(Dispatchers.Unconfined) {
                        vm.state.collect { if (it.loaded) drafts += it.draft }
                    }
                }
            }
            assertNotSame(first, vm)
            withTimeout(5_000) { listening.receive() }
            val state = vm.state.value
            assertEquals(listOf(id), state.view.promptReceipts)
            val replies = Transcript.blocks(state.view).filterIsInstance<Block.Text>()
            assertEquals(listOf("ack: FirstLetter23"), replies.map { it.text })
            leave(vm, store)
            draftsOnReopen += drafts
        }
        release.countDown()
        assertEquals(listOf("PUT /api/sessions/first/draft", "POST /api/sessions/first/prompt"), writes)
        assertEquals(1, posted.size)
        assertEquals(draft, saved.get())
        assertEquals("first loaded composer on each reopen", listOf("", ""), draftsOnReopen.map { it.firstOrNull() })
        assertTrue("accepted draft reappeared: $draftsOnReopen", draftsOnReopen.flatten().all { it.isEmpty() })
    }

    @Test
    fun `only the sending account session and exact receipt can hide a saved first draft`() = runBlocking {
        val chat = ReopenChat()
        val id = chat.submit()
        assertEquals(chat.text, chat.read(receipt = null))
        assertEquals(chat.text, chat.read(receipt = "another-request"))
        assertEquals(chat.text, chat.read(session = "copy"))
        assertEquals(chat.text, chat.read(client = createApi(chat.server)))
        assertEquals("", chat.read())
        chat.saved.set("replacement")
        assertEquals("replacement", chat.read())
        chat.saved.set(chat.text)
        assertEquals(chat.text, chat.read(receipt = id))
    }

    @Test
    fun `a matching receipt does not claim a restored or unconfirmed edit or a later prompt`() = runBlocking {
        for (chat in listOf(
            ReopenChat(restored = true), ReopenChat(holdSave = true), ReopenChat(later = true),
            ReopenChat(text = "/extension"), ReopenChat(text = "!example"),
        )) {
            chat.submit()
            assertEquals(chat.text, chat.read())
        }
    }

    @Test
    fun `retyping even the same text after sending or during a reopen wins over the old receipt`() = runBlocking {
        val retyped = ReopenChat()
        retyped.submit(retype = true)
        assertEquals(retyped.text, retyped.read())

        for (replacement in listOf("first text", "new draft")) {
            val chat = ReopenChat()
            chat.submit()
            assertEquals(replacement, chat.read(editDuringSnapshot = replacement))
            assertEquals(replacement, chat.read())
        }
    }

    @Test
    fun `switching signing out and deleting discard accepted draft ownership even after restore`() = runBlocking {
        for (action in listOf("switch", "sign out", "delete")) {
            val chat = ReopenChat()
            val accounts = AccountViewModelStores()
            accounts.sync(AuthState.SignedIn("http://one.example", "owner@example.test", chat.api))
            chat.submit()
            assertEquals("", chat.read())
            withContext(mainDispatcher) {
                when (action) {
                    "switch" -> accounts.sync(AuthState.SignedIn("http://two.example", "other@example.test", createApi(chat.server)))
                    "sign out" -> accounts.sync(AuthState.Loading)
                    "delete" -> chat.api.deleteSession("first")
                    else -> error("unknown account or chat action: $action")
                }
            }
            assertEquals(action, chat.text, chat.read())
        }
    }

    @Test
    fun quickSendThenCloseDoesNotRestoreTheDraftSavedByTheCloseFlush() = runBlocking {
        val chat = ReopenChat(holdEvents = true)
        val id = chat.submit(quick = true)
        assertEquals(listOf("POST /api/sessions/first/prompt", "PUT /api/sessions/first/draft"), chat.writes)
        assertEquals(listOf(chat.text), chat.completedSaves)
        assertEquals(chat.text, chat.saved.get())

        val reopened = chat.read(receipt = id)
        assertEquals(2, chat.writes.size)
        assertEquals(chat.text, chat.saved.get())
        assertEquals("first loaded draft after a successful close flush of the accepted prompt", "", reopened)
    }

    @Test
    fun erasingAnUnsavedCharacterDoesNotBringBackTheAcceptedDraft() = runBlocking {
        val chat = ReopenChat(holdEvents = true)
        val id = chat.submit()
        assertEquals(listOf(chat.text), chat.completedSaves)
        assertEquals(chat.text, chat.saved.get())
        val first = chat.read(receipt = id) { vm ->
            assertEquals("", vm.state.value.draft)
            vm.onDraftChange("x")
            assertEquals("x", vm.state.value.draft)
            vm.onDraftChange("")
            assertEquals("", vm.state.value.draft)
        }
        assertEquals("accepted draft hidden on first load", "", first)
        assertEquals(listOf("PUT /api/sessions/first/draft", "POST /api/sessions/first/prompt"), chat.writes)
        assertEquals(chat.text, chat.saved.get())

        val reopened = chat.read(receipt = id)
        assertEquals(2, chat.writes.size)
        assertEquals(chat.text, chat.saved.get())
        assertEquals("first loaded draft after typing and erasing an unsaved character", "", reopened)
    }

    @Test
    fun `only a matching receipt hides the quick send across repeated opens and discarded edits`() = runBlocking {
        val chat = ReopenChat(holdEvents = true)
        val id = chat.submit(quick = true)
        assertEquals(chat.text, chat.read(receipt = null))
        assertEquals(chat.text, chat.read(receipt = "unrelated"))
        repeat(2) {
            assertEquals("", chat.read(receipt = id) { vm ->
                val replies = Transcript.blocks(vm.state.value.view).filterIsInstance<Block.Text>()
                assertEquals(listOf("received"), replies.map { it.text })
                vm.onDraftChange("x")
                vm.onDraftChange("")
            })
        }
        assertEquals("", chat.read())
        assertEquals(listOf("POST /api/sessions/first/prompt", "PUT /api/sessions/first/draft"), chat.writes)
        assertEquals(chat.text, chat.saved.get())
    }

    @Test
    fun `a failed close save or a new edit before close cannot prove a quick send`() = runBlocking {
        val failed = ReopenChat(holdEvents = true, failSave = true)
        failed.submit(quick = true)
        assertEquals(failed.text, failed.saved.get())
        assertEquals(failed.text, failed.read())
        val retyped = ReopenChat(holdEvents = true)
        retyped.submit(quick = true, retype = true)
        assertEquals(listOf(retyped.text), retyped.completedSaves)
        assertEquals(retyped.text, retyped.read())
    }

    @Test
    fun `a snapshot started before the close save succeeds does not borrow its proof`() = runBlocking {
        val chat = ReopenChat(holdEvents = true, pauseClose = true)
        chat.submit(quick = true)
        assertTrue(chat.completedSaves.isEmpty())
        assertEquals(chat.text, chat.read(finishCloseDuringSnapshot = true))
        assertEquals(listOf(chat.text), chat.completedSaves)
        assertEquals("", chat.read())
        assertEquals(2, chat.writes.size)
    }

    @Test
    fun `a late close save cannot claim a newer identical edit or survive deletion`() = runBlocking {
        for (delete in listOf(false, true)) {
            val chat = ReopenChat(holdEvents = true, pauseClose = true)
            chat.submit(quick = true)
            assertTrue(chat.completedSaves.isEmpty())
            assertEquals(chat.text, chat.read())
            if (delete) {
                withContext(mainDispatcher) { chat.api.deleteSession("first") }
            } else {
                assertEquals(chat.text, chat.read(editDuringSnapshot = chat.text))
                assertEquals(listOf(chat.text), chat.completedSaves)
            }
            chat.finishClose()
            assertEquals(if (delete) 1 else 2, chat.completedSaves.size)
            assertEquals(chat.text, chat.read())
            assertEquals(1, chat.writes.count { it.startsWith("POST ") })
        }
    }

    @Test
    fun `a replacement even with identical words wins after a masked reopen`() = runBlocking {
        for (text in listOf("first text", "different text")) {
            val chat = ReopenChat(holdEvents = true)
            chat.submit(quick = true)
            assertEquals("", chat.read { vm ->
                vm.onDraftChange("new")
                vm.onDraftChange(text)
            })
            assertEquals(listOf(chat.text, text), chat.completedSaves)
            assertEquals(text, chat.read())
            assertEquals(1, chat.writes.count { it.startsWith("POST ") })
        }
    }

    @Test
    fun `several confirmed quick sends leave the accepted first draft hidden across refreshes and reopens`() = runBlocking {
        val chat = ReopenChat(holdEvents = true, acceptLater = { true })
        val firstId = chat.submit()
        val later = listOf("second", "third", "fourth")
        assertEquals("", chat.read { vm ->
            for (text in later) {
                vm.onDraftChange(text)
                vm.send()
                assertTrue(vm.state.value.sending)
                val delivered = vm.state.first { !it.sending }
                assertNull(delivered.error)
                assertEquals("", delivered.draft)
            }
        })
        val ids = chat.posted.map { requireNotNull(it.requestId) }
        assertEquals(firstId, ids.first())
        assertEquals(listOf(chat.text) + later, chat.posted.map { it.text })
        assertTrue(ids.all { it.isNotBlank() })
        assertEquals(4, ids.toSet().size)
        repeat(2) {
            val shown = mutableListOf<String>()
            assertEquals("", chat.read(observed = shown) { vm ->
                val state = vm.state.value
                assertEquals(ids, state.view.promptReceipts)
                val replies = Transcript.blocks(state.view).filterIsInstance<Block.Text>()
                assertEquals(listOf("received") + later.map { "ack: $it" }, replies.map { it.text })
                vm.refresh()
                vm.state.first { it.readingGeneration != state.readingGeneration }
            })
            assertTrue("first draft resurfaced: $shown", shown.size >= 2 && shown.all { it.isEmpty() })
        }
        assertEquals(chat.text, chat.read(receipt = null))
        assertEquals(listOf("PUT /api/sessions/first/draft") + List(4) { "POST /api/sessions/first/prompt" }, chat.writes)
        assertEquals(chat.text, chat.saved.get())
    }

    @Test
    fun `a refusal cannot resume a mask when the unsuccessful text is discarded`() = runBlocking {
        val chat = ReopenChat(holdEvents = true, acceptLater = { false })
        chat.submit()
        assertEquals("", chat.read { vm ->
            vm.onDraftChange("refused")
            vm.send()
            val failed = vm.state.first { it.error != null }
            assertEquals("refused", failed.draft)
            vm.onDraftChange("")
        })
        assertEquals(chat.text, chat.read())
        assertEquals(listOf("PUT /api/sessions/first/draft", "POST /api/sessions/first/prompt", "POST /api/sessions/first/prompt"), chat.writes)
    }

    @Test
    fun `a missing answer or typing during delivery preserves a new draft even with the original words`() = runBlocking {
        for (answer in listOf(false, true)) {
            val started = CompletableDeferred<Unit>()
            val release = CountDownLatch(1).also { latches += it }
            val chat = ReopenChat(holdEvents = true, acceptLater = {
                started.complete(Unit)
                release.await()
                answer
            })
            chat.submit()
            assertEquals("", chat.read { vm ->
                vm.onDraftChange(if (answer) "sending" else chat.text)
                vm.send()
                started.await()
                assertTrue(vm.state.value.sending)
                if (answer) {
                    vm.onDraftChange(chat.text)
                    release.countDown()
                    val delivered = vm.state.first { !it.sending }
                    assertNull(delivered.error)
                    assertEquals(chat.text, delivered.draft)
                }
            })
            release.countDown()
            assertEquals(listOf(chat.text, chat.text), chat.completedSaves)
            assertEquals(chat.text, chat.read())
            assertEquals(2, chat.posted.size)
        }
    }

    @Test
    fun `a stale editor cannot reinstate the mask on delivery`() = runBlocking {
        val chat = ReopenChat(holdEvents = true, acceptLater = { true })
        chat.submit()
        assertEquals("", chat.read { older ->
            assertEquals("", chat.read())
            older.onDraftChange("older editor")
            older.send()
            assertNull(older.state.first { !it.sending }.error)
        })
        assertEquals(chat.text, chat.read())
        assertEquals(2, chat.posted.size)
        assertEquals(listOf(chat.text), chat.completedSaves)
    }

    private enum class ReplyPhase(val running: Boolean, val waiting: Boolean) {
        Accepted(false, true), Started(true, true), Streaming(true, false);

        fun check(state: ChatUiState) {
            assertEquals(running, state.running)
            assertEquals(waiting, state.awaitingResponse)
            assertEquals(this == Streaming, state.view.streaming != null)
        }
    }

    @Test
    fun `confirmed main sends before and during the first reply keep the original draft hidden`() = runBlocking {
        for (phase in ReplyPhase.entries) {
            val chat = ReopenChat(holdEvents = true)
            val original = chat.submit()
            chat.duringReply(phase)
            val next = "one more thing"
            assertEquals("", chat.read { vm ->
                vm.onDraftChange(next)
                phase.check(vm.state.value)
                assertEquals(listOf(original), vm.state.value.view.promptReceipts)
                assertEquals(listOf(chat.text), chat.completedSaves)
                vm.send(null)
                assertTrue(vm.state.value.sending)
                val accepted = vm.state.first { !it.sending }
                assertNull(accepted.error)
                assertEquals("", accepted.draft)
            })
            val second = requireNotNull(chat.posted.last().requestId)
            assertTrue(second.isNotBlank() && second != original)
            assertEquals(
                listOf(
                    PromptBody(chat.text, original, timeZone = java.time.ZoneId.systemDefault().id),
                    PromptBody(next, second, timeZone = java.time.ZoneId.systemDefault().id),
                ),
                chat.posted,
            )
            repeat(2) {
                val shown = mutableListOf<String>()
                assertEquals("", chat.read(observed = shown) { vm ->
                    val before = vm.state.value
                    vm.refresh()
                    val after = vm.state.first { it.readingGeneration != before.readingGeneration }
                    for (state in listOf(before, after)) {
                        assertEquals(listOf(original, second), state.view.promptReceipts)
                        assertEquals(listOf(next), state.view.queue.steering)
                        assertTrue(state.view.queue.followUp.isEmpty())
                    }
                })
                assertTrue("$phase: $shown", shown.size >= 2 && shown.all { it.isEmpty() })
            }
            assertEquals(chat.text, chat.saved.get())
            assertEquals(listOf("PUT /api/sessions/first/draft") + List(2) { "POST /api/sessions/first/prompt" }, chat.writes)
        }
    }

    @Test
    fun `a new draft wins over a delayed main send even when it repeats the first text`() = runBlocking {
        for (phase in ReplyPhase.entries) {
            val chat = ReopenChat(holdEvents = true)
            chat.submit()
            val posted = CompletableDeferred<Unit>()
            val release = CountDownLatch(1).also { latches += it }
            chat.duringReply(phase) {
                posted.complete(Unit)
                release.await()
                true
            }
            assertEquals("", chat.read { vm ->
                vm.onDraftChange("next")
                phase.check(vm.state.value)
                vm.send(null)
                posted.await()
                assertTrue(vm.state.value.sending)
                vm.onDraftChange(chat.text)
                release.countDown()
                val delivered = vm.state.first { !it.sending }
                assertNull(delivered.error)
                assertEquals(chat.text, delivered.draft)
            })
            assertEquals(listOf(chat.text, chat.text), chat.completedSaves)
            assertEquals(chat.text, chat.read())
            assertEquals(2, chat.posted.size)
        }
    }

    @Test
    fun `leaving before the main send is confirmed preserves its same word draft`() = runBlocking {
        val chat = ReopenChat(holdEvents = true)
        chat.submit()
        val queued = CompletableDeferred<Unit>()
        val release = CountDownLatch(1).also { latches += it }
        chat.duringReply(ReplyPhase.Started, beforeAnswer = {
            queued.complete(Unit)
            release.await()
        })
        assertEquals("", chat.read { vm ->
            vm.onDraftChange(chat.text)
            ReplyPhase.Started.check(vm.state.value)
            vm.send(null)
            queued.await()
            assertTrue(vm.state.value.sending)
        })
        release.countDown()
        assertEquals(listOf(chat.text, chat.text), chat.completedSaves)
        assertEquals(chat.text, chat.read { vm ->
            assertEquals(listOf(chat.text), vm.state.value.view.queue.steering)
        })
        assertEquals(2, chat.posted.map { it.requestId }.toSet().size)
    }

    @Test
    fun `refused main sends and explicit follow ups do not renew first draft ownership`() = runBlocking {
        for (followUp in listOf(false, true)) {
            val chat = ReopenChat(holdEvents = true)
            chat.submit()
            val phase = if (followUp) ReplyPhase.Streaming else ReplyPhase.Accepted
            chat.duringReply(phase) { followUp }
            val behavior = if (followUp) "followUp" else null
            assertEquals("", chat.read { vm ->
                vm.onDraftChange("next")
                phase.check(vm.state.value)
                vm.send(behavior)
                if (followUp) {
                    assertNull(vm.state.first { !it.sending }.error)
                } else {
                    assertEquals("next", vm.state.first { it.error != null }.draft)
                    vm.onDraftChange("")
                }
            })
            assertEquals(behavior, chat.posted.last().behavior)
            assertEquals(chat.text, chat.read())
            assertEquals(listOf(chat.text), chat.completedSaves)
            assertEquals(2, chat.posted.size)
        }
    }

    private inner class ReopenChat(
        val text: String = "first text",
        private val restored: Boolean = false,
        private val holdSave: Boolean = false,
        private val later: Boolean = false,
        private val holdEvents: Boolean = false,
        private val failSave: Boolean = false,
        private val pauseClose: Boolean = false,
        private val acceptLater: (() -> Boolean)? = null,
    ) {
        private val laterAccepted = CopyOnWriteArrayList<PromptBody>()
        private val closeGate = CountDownLatch(1).also { latches += it }
        private var delayedFlush: Job? = null
        val saved = AtomicReference(if (restored) text else "")
        val writes = CopyOnWriteArrayList<String>()
        val completedSaves = CopyOnWriteArrayList<String>()
        private val listening = CompletableDeferred<Unit>()
        val posted = CopyOnWriteArrayList<PromptBody>()
        private val received = CompletableDeferred<String>()
        private val included = AtomicReference<String?>(null)
        private val saveStarted = CompletableDeferred<Unit>()
        private val release = CountDownLatch(1).also { latches += it }
        private val pauseSnapshot = AtomicBoolean(false)
        private val snapshotStarted = CompletableDeferred<Unit>()
        private val resumeSnapshot = CountDownLatch(1).also { latches += it }
        private val idle = Channel<Unit>(Channel.UNLIMITED)
        private val http = newHttpClient(object : EventListener() {
            override fun callStart(call: Call) {
                val request = call.request()
                if (request.method != "GET") writes += "${request.method} ${request.url.encodedPath}"
            }

            override fun callEnd(call: Call) {
                if (call.request().method == "PUT") completedSaves += saved.get()
            }
        }).apply { dispatcher.idleCallback = Runnable { idle.trySend(Unit) } }
        val server = startServer { request ->
            when {
                request.method == "DELETE" -> MockResponse.Builder().code(204).build()
                request.url.encodedPath.endsWith("/events") -> {
                    listening.complete(Unit)
                    release.await()
                    val event = if (received.isCompleted) receipt(received.getCompleted()) else ": idle\n\n"
                    MockResponse.Builder().addHeader("Content-Type", "text/event-stream").body(event).build()
                }
                request.method == "GET" -> {
                    val draft = saved.get()
                    if (pauseSnapshot.getAndSet(false)) {
                        snapshotStarted.complete(Unit)
                        resumeSnapshot.await()
                    }
                    val messages = when {
                        holdEvents && received.isCompleted -> """${user(posted.first().text)},
                            {"role":"assistant","stopReason":"stop","content":[{"type":"text","text":"received"}]}"""
                        later || received.isCompleted -> user("previous message")
                        else -> ""
                    }
                    val replies = laterAccepted.joinToString("") { prompt ->
                        """,${user(prompt.text)}, {"role":"assistant","stopReason":"stop",
                            "content":[{"type":"text","text":${quoted("ack: ${prompt.text}")}}]}"""
                    }
                    val ids = listOfNotNull(included.get()) + laterAccepted.mapNotNull { it.requestId }
                    val cursor = if (holdEvents && !received.isCompleted) "e1:1" else null
                    jsonAnswer("""{
                        "session":{"id":${quoted(request.url.pathSegments.last())}},"draft":${quoted(draft)},"cursor":${quoted(cursor)},
                        "view":{"messages":[$messages$replies],"promptReceipts":[${ids.joinToString(",") { quoted(it) }}]}
                    }""")
                }
                request.url.encodedPath.endsWith("/draft") -> {
                    saved.set(AppPreferences.json.decodeFromString<DraftBody>(request.body!!.utf8()).draft)
                    if (saveStarted.complete(Unit)) {
                        if (holdSave) release.await()
                        if (pauseClose) closeGate.await()
                    }
                    if (failSave) ambiguousResponse() else MockResponse.Builder().code(204).build()
                }
                acceptLater != null && received.isCompleted && request.url.encodedPath.endsWith("/prompt") -> {
                    val prompt = promptBody(request)
                    posted += prompt
                    if (acceptLater.invoke()) {
                        laterAccepted += prompt
                        jsonAnswer("""{"disposition":"started"}""", 202)
                    } else jsonAnswer("""{"error":{"code":"pi-refused","message":"Refused"}}""", 409)
                }
                else -> {
                    val id = if (request.url.encodedPath.endsWith("/bash")) {
                        AppPreferences.json.decodeFromString<BashBody>(request.body!!.utf8()).requestId
                    } else promptBody(request).also { posted += it }.requestId
                    received.complete(requireNotNull(id))
                    release.await()
                    if (holdEvents) jsonAnswer("""{"disposition":"started"}""", 202) else ambiguousResponse()
                }
            }
        }
        val api = ApiClient(server.url("/"), http, if (holdEvents) newHttpClient() else http, { "csrf" }) {}

        suspend fun submit(retype: Boolean = false, quick: Boolean = false): String = withTimeout(5_000) {
            val (vm, store) = withContext(mainDispatcher) {
                createViewModel(server, "first", api = api, draftDebounceMs = if (quick) 700L else 0L)
            }
            idle.receive()
            if (holdEvents) listening.await()
            if (quick) {
                withContext(mainDispatcher) {
                    assertFalse(vm.state.value.hasMessages)
                    vm.onDraftChange(text)
                    vm.send()
                }
            } else {
                if (!restored) {
                    withContext(mainDispatcher) { vm.onDraftChange(text) }
                    if (holdSave) saveStarted.await() else idle.receive()
                }
                assertEquals(text, saved.get())
                withContext(mainDispatcher) { vm.send() }
            }
            val id = received.await()
            if (holdEvents) {
                assertTrue(id.isNotBlank())
                assertEquals(listOf(PromptBody(text = text, requestId = id, timeZone = java.time.ZoneId.systemDefault().id)), posted)
                assertTrue(vm.state.value.sending)
                assertTrue(vm.state.value.view.promptReceipts.isEmpty())
                assertEquals(text, vm.state.value.draft)
            }
            if (quick) {
                assertEquals(listOf("POST /api/sessions/first/prompt"), writes)
                assertEquals("", saved.get())
            }
            val job = requireNotNull(vm.viewModelScope.coroutineContext[Job])
            withContext(mainDispatcher) {
                if (retype) {
                    vm.onDraftChange("")
                    vm.onDraftChange(text)
                }
                store.clear()
            }
            if (holdEvents) job.join()
            release.countDown()
            val flushes = requireNotNull(flushScope.coroutineContext[Job]).children
            if (pauseClose) {
                saveStarted.await()
                delayedFlush = flushes.single()
            } else flushes.toList().joinAll()
            id
        }

        fun duringReply(phase: ReplyPhase, beforeAnswer: () -> Unit = {}, accept: () -> Boolean = { true }) {
            val original = server.dispatcher
            val stream = CountDownLatch(1).also { latches += it }
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse = when (request.url.encodedPath) {
                    "/api/sessions/first/events" -> {
                        stream.await()
                        MockResponse.Builder().code(204).build()
                    }
                    "/api/sessions/first/prompt" -> {
                        val prompt = promptBody(request)
                        posted += prompt
                        if (accept()) {
                            laterAccepted += prompt
                            beforeAnswer()
                            jsonAnswer("""{"disposition":"queued"}""")
                        } else jsonAnswer("""{"error":{"code":"pi-refused","message":"Refused"}}""", 409)
                    }
                    "/api/sessions/first" -> {
                        // The started receipt can precede agent_start. Pi is running by the time the next POST arrives.
                        val pending = laterAccepted.toList()
                        val running = phase.running || pending.isNotEmpty()
                        val ids = listOf(received.getCompleted()) + pending.mapNotNull { it.requestId }
                        val reply = if (phase.waiting) "null" else
                            """{"role":"assistant","content":[{"type":"text","text":"Checking…"}]}"""
                        val (followUp, steer) = pending.partition { it.behavior == "followUp" }
                        jsonAnswer("""{
                            "session":{"id":"first","running":$running,"hasMessages":$running},
                            "draft":${quoted(saved.get())},"cursor":"e1:${2 + phase.ordinal + 3 * pending.size}",
                            "view":{"host":{"status":"ready"},"running":$running,"awaitingResponse":${phase.waiting},
                                "messages":[${if (running) user(text) else ""}],"streaming":$reply,
                                "promptReceipts":[${ids.joinToString(",") { quoted(it) }}],
                                "queue":{"steering":[${steer.joinToString(",") { quoted(it.text) }}],
                                    "followUp":[${followUp.joinToString(",") { quoted(it.text) }}]}}
                        }""")
                    }
                    else -> original.dispatch(request)
                }
            }
        }

        suspend fun finishClose() = withTimeout(5_000) {
            closeGate.countDown()
            requireNotNull(delayedFlush).join()
        }

        suspend fun read(
            session: String = "first",
            client: ApiClient = api,
            receipt: String? = received.getCompleted(),
            editDuringSnapshot: String? = null,
            finishCloseDuringSnapshot: Boolean = false,
            observed: MutableList<String>? = null,
            onLoaded: (suspend (ChatViewModel) -> Unit)? = null,
        ): String = withTimeout(5_000) {
            included.set(receipt)
            pauseSnapshot.set(editDuringSnapshot != null || finishCloseDuringSnapshot)
            val loaded = CompletableDeferred<ChatUiState>()
            val (vm, store) = withContext(mainDispatcher) {
                createViewModel(server, session, api = client, draftDebounceMs = if (holdEvents) 700L else 50L).also { (vm, _) ->
                    vm.viewModelScope.launch(Dispatchers.Unconfined) {
                        if (observed == null) loaded.complete(vm.state.first { it.loaded })
                        else vm.state.collect { state ->
                            if (state.loaded) {
                                observed.add(state.draft)
                                loaded.complete(state)
                            }
                        }
                    }
                }
            }
            if (editDuringSnapshot != null || finishCloseDuringSnapshot) {
                snapshotStarted.await()
                if (editDuringSnapshot != null) withContext(mainDispatcher) { vm.onDraftChange(editDuringSnapshot) }
                if (finishCloseDuringSnapshot) finishClose()
                resumeSnapshot.countDown()
            }
            val state = loaded.await()
            assertEquals(listOfNotNull(receipt) + laterAccepted.mapNotNull { it.requestId }, state.view.promptReceipts)
            withContext(mainDispatcher) {
                onLoaded?.invoke(vm)
                store.clear()
            }
            requireNotNull(flushScope.coroutineContext[Job]).children.filterNot { it === delayedFlush }.toList().joinAll()
            state.draft
        }
    }

    @Test
    fun `a receipt in a replacement snapshot confirms only the matching submission in that chat`() = runBlocking {
        val received = CopyOnWriteArrayList<PromptBody>()
        val accepted = AtomicReference<String?>(null)
        val server = startServer { request ->
            val id = request.url.pathSegments[2]
            when (request.url.pathSegments.last()) {
                "s1", "s2" -> MockResponse.Builder().body(deliverySnapshot(id, accepted.get())).build()
                "prompt" -> {
                    received += promptBody(request)
                    ambiguousResponse()
                }
                "draft" -> MockResponse.Builder().code(204).build()
                else -> MockResponse.Builder().code(404).build()
            }
        }
        val first = withContext(mainDispatcher) { createViewModel(server, "s1", foreground = MutableStateFlow(false)).first }
        val second = withContext(mainDispatcher) { createViewModel(server, "s2", foreground = MutableStateFlow(false)).first }
        withTimeout(5_000) { first.state.first { it.loaded }; second.state.first { it.loaded } }
        withContext(mainDispatcher) { first.send() }
        withTimeout(5_000) { first.state.first { it.error != null } }
        withContext(mainDispatcher) { second.send() }
        withTimeout(5_000) { second.state.first { it.error != null } }
        assertEquals(2, received.map { it.requestId }.toSet().size)
        assertEquals(10, received.size)
        accepted.set(received.first().requestId)
        withContext(mainDispatcher) { first.refresh(); second.refresh() }
        withTimeout(5_000) { first.state.first { it.draft.isEmpty() } }
        val unrelated = withTimeout(5_000) { second.state.first { it.view.promptReceipts.isNotEmpty() } }
        assertEquals("old prompt", unrelated.draft)
        assertEquals(10, received.size)
    }

    @Test
    fun `a refusal stops at once, and sending the same input again reuses its id`() = runBlocking {
        val posted = CopyOnWriteArrayList<PromptBody>()
        val server = startServer { request ->
            when (request.url.encodedPath) {
                "/api/sessions/s1" -> MockResponse.Builder().body(deliverySnapshot("s1")).build()
                "/api/sessions/s1/prompt" -> {
                    posted += promptBody(request)
                    when (posted.size) {
                        1 -> MockResponse.Builder().code(409).body("""{"error":{"code":"pi-refused","message":"Pi refused"}}""").build()
                        in 2..6 -> ambiguousResponse()
                        else -> MockResponse.Builder().body("""{"disposition":"started"}""").build()
                    }
                }
                "/api/sessions/s1/draft" -> MockResponse.Builder().code(204).build()
                else -> MockResponse.Builder().code(404).build()
            }
        }
        val (vm, _) = withContext(mainDispatcher) { createViewModel(server, "s1", foreground = MutableStateFlow(false)) }
        withTimeout(5_000) { vm.state.first { it.loaded } }
        withContext(mainDispatcher) { vm.send() }
        val refused = withTimeout(5_000) { vm.state.first { it.error == "Pi refused" } }
        assertEquals("old prompt", refused.draft)
        assertEquals(1, posted.size)

        withContext(mainDispatcher) { vm.send() }
        val undelivered = withTimeout(5_000) { vm.state.first { !it.sending && it.error != null && posted.size == 6 } }
        assertEquals("old prompt", undelivered.draft)
        withContext(mainDispatcher) { vm.send() }
        withTimeout(5_000) { vm.state.first { !it.sending && it.draft.isEmpty() } }
        assertEquals(7, posted.size)
        assertEquals(1, posted.map { it.requestId }.toSet().size)
    }

    @Test
    fun `an upload rejected before posting keeps the attachment and never claims uncertain delivery`() = runBlocking {
        val posts = AtomicInteger(0)
        val server = startServer { request ->
            val path = request.url.encodedPath
            when {
                path == "/api/sessions/s1" -> MockResponse.Builder().body(deliverySnapshot("s1")).build()
                path == "/api/sessions/s1/prompt" -> {
                    posts.incrementAndGet()
                    ambiguousResponse()
                }
                path.contains("/attachments/") -> MockResponse.Builder().code(413).body("{}").build()
                path.endsWith("/draft") -> MockResponse.Builder().code(204).build()
                else -> MockResponse.Builder().code(404).build()
            }
        }
        val (vm, _) = withContext(mainDispatcher) { createViewModel(server, "s1", foreground = MutableStateFlow(false)) }
        withTimeout(5_000) { vm.state.first { it.loaded } }
        val file = pickedFileFromBytes("old.txt", "text/plain", byteArrayOf(1))
        withContext(mainDispatcher) { vm.attach(listOf(file)); vm.send() }
        val failed = withTimeout(5_000) { vm.state.first { it.error != null } }
        assertEquals("old prompt", failed.draft)
        assertEquals(listOf(file), failed.attachments)
        assertEquals(0, posts.get())
    }

    @Test
    fun quickSecondSendDoesNotRestoreTheAcceptedFirstDraftOnReopen() = runBlocking {
        val first = "saved first"
        val second = "quick second"
        val saved = AtomicReference("")
        val posted = CopyOnWriteArrayList<PromptBody>()
        val listening = CompletableDeferred<Unit>()
        val accepted = CompletableDeferred<Unit>()
        val release = CountDownLatch(1).also { latches += it }
        val server = startServer { request ->
            when (request.url.encodedPath) {
                "/api/sessions/r1" -> {
                    val turns = posted.toList()
                    val receipts = turns.joinToString(",") { quoted(it.requestId) }
                    val messages = turns.joinToString(",") { prompt ->
                        """${user(prompt.text)}, {"role":"assistant","stopReason":"stop",
                          "content":[{"type":"text","text":${quoted("ack: ${prompt.text}")}}]}"""
                    }
                    jsonAnswer("""{
                        "session":{"id":"r1","hasMessages":${turns.isNotEmpty()}},"draft":${quoted(saved.get())},
                        "cursor":${quoted(if (turns.isEmpty()) "e1:1" else null)},
                        "view":{"messages":[$messages],"promptReceipts":[$receipts]}
                    }""")
                }
                "/api/sessions/r1/events" -> {
                    listening.complete(Unit)
                    release.await()
                    val event = posted.firstOrNull()?.requestId?.let(::receipt) ?: ": idle\n\n"
                    MockResponse.Builder().addHeader("Content-Type", "text/event-stream").body(event).build()
                }
                "/api/sessions/r1/draft" -> {
                    saved.set(AppPreferences.json.decodeFromString<DraftBody>(request.body!!.utf8()).draft)
                    MockResponse.Builder().code(204).build()
                }
                "/api/sessions/r1/prompt" -> {
                    posted += promptBody(request)
                    if (accepted.complete(Unit)) release.await()
                    jsonAnswer("""{"disposition":"started"}""", 202)
                }
                else -> jsonAnswer("{}", 404)
            }
        }
        val writes = CopyOnWriteArrayList<String>()
        val http = newHttpClient(object : EventListener() {
            override fun callStart(call: Call) {
                val request = call.request()
                if (request.method != "GET") writes += "${request.method} ${request.url.encodedPath}"
            }
        })
        val idle = Channel<Unit>(Channel.UNLIMITED)
        http.dispatcher.idleCallback = Runnable { idle.trySend(Unit) }
        val api = ApiClient(server.url("/"), http, newHttpClient(), { "csrf" }) {}
        suspend fun open(): Triple<ChatViewModel, ViewModelStore, ChatUiState> {
            val loaded = CompletableDeferred<ChatUiState>()
            val (vm, store) = withContext(mainDispatcher) {
                createViewModel(server, "r1", draftDebounceMs = 700L, api = api).also { (vm, _) ->
                    vm.viewModelScope.launch(Dispatchers.Unconfined) {
                        loaded.complete(vm.state.first { it.loaded })
                    }
                }
            }
            return Triple(vm, store, withTimeout(5_000) { loaded.await() })
        }
        suspend fun leave(vm: ChatViewModel, store: ViewModelStore) {
            val job = requireNotNull(vm.viewModelScope.coroutineContext[Job])
            withContext(mainDispatcher) { store.clear() }
            withTimeout(5_000) {
                job.join()
                requireNotNull(flushScope.coroutineContext[Job]).children.toList().joinAll()
            }
        }
        fun replies(state: ChatUiState) = Transcript.blocks(state.view).filterIsInstance<Block.Text>().map { it.text }

        val (original, originalStore, initial) = open()
        assertFalse(initial.hasMessages)
        withTimeout(5_000) { listening.await(); idle.receive() }
        withContext(mainDispatcher) { original.onDraftChange(first) }
        withTimeout(5_000) { idle.receive() }
        assertEquals(first, saved.get())
        withContext(mainDispatcher) { original.send() }
        withTimeout(5_000) { accepted.await() }
        val firstId = requireNotNull(posted.single().requestId)
        assertTrue(firstId.isNotBlank())
        assertEquals(PromptBody(first, firstId, timeZone = java.time.ZoneId.systemDefault().id), posted.single())
        assertTrue(original.state.value.sending)
        assertTrue(original.state.value.view.promptReceipts.isEmpty())
        leave(original, originalStore)
        release.countDown()

        val (next, nextStore, restored) = open()
        assertEquals(listOf(firstId), restored.view.promptReceipts)
        assertEquals(listOf("ack: $first"), replies(restored))
        assertEquals("", restored.draft)
        assertEquals(listOf("PUT /api/sessions/r1/draft", "POST /api/sessions/r1/prompt"), writes)
        withContext(mainDispatcher) {
            next.onDraftChange(second)
            next.send()
            assertTrue(next.state.value.sending)
        }
        val delivered = withTimeout(5_000) { next.state.first { !it.sending } }
        assertNull(delivered.error)
        assertEquals("", delivered.draft)
        assertEquals(2, posted.size)
        val secondId = requireNotNull(posted.last().requestId)
        assertTrue(secondId.isNotBlank() && secondId != firstId)
        assertEquals(PromptBody(second, secondId, timeZone = java.time.ZoneId.systemDefault().id), posted.last())
        leave(next, nextStore)

        val (last, lastStore, reopened) = open()
        assertEquals(listOf(firstId, secondId), reopened.view.promptReceipts)
        assertEquals(listOf("ack: $first", "ack: $second"), replies(reopened))
        leave(last, lastStore)
        assertEquals(listOf("PUT /api/sessions/r1/draft", "POST /api/sessions/r1/prompt", "POST /api/sessions/r1/prompt"), writes)
        assertEquals(2, posted.size)
        assertEquals(first, saved.get())
        assertEquals("first loaded composer after the second successful send", "", reopened.draft)
    }

    @Test
    fun quickMainSendWhileRunningDoesNotRestoreTheAcceptedFirstDraft() = runBlocking {
        val chat = ReopenChat(holdEvents = true)
        val firstId = chat.submit()
        assertEquals(listOf(chat.text), chat.completedSaves)
        val next = "also check this"
        val queued = CopyOnWriteArrayList<PromptBody>()
        val snapshots = CopyOnWriteArrayList<String>()
        val streamGate = CountDownLatch(1).also { latches += it }
        // The original destination is gone, but Pi is still streaming its first reply.
        chat.server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when (request.url.encodedPath) {
                "/api/sessions/first" -> {
                    val draft = chat.saved.get().also { snapshots += it }
                    val pending = queued.toList()
                    val receipts = (listOf(firstId) + pending.map { it.requestId }).joinToString(",") { quoted(it) }
                    val steering = pending.joinToString(",") { quoted(it.text) }
                    jsonAnswer("""{
                        "session":{"id":"first","running":true,"hasMessages":true},
                        "draft":${quoted(draft)},"cursor":"e1:${5 + pending.size * 2}",
                        "view":{"host":{"status":"ready"},"running":true,"awaitingResponse":false,
                            "messages":[${user(chat.text)}],"promptReceipts":[$receipts],
                            "streaming":{"role":"assistant","content":[{"type":"text","text":"Checking…"}]},
                            "queue":{"steering":[$steering],"followUp":[]}}
                    }""")
                }
                "/api/sessions/first/events" -> {
                    streamGate.await()
                    MockResponse.Builder().code(204).build()
                }
                "/api/sessions/first/prompt" -> {
                    queued += promptBody(request)
                    jsonAnswer("""{"disposition":"queued"}""")
                }
                else -> jsonAnswer("{}", 404)
            }
        }
        suspend fun visit(block: suspend (ChatViewModel, List<ChatUiState>) -> Unit) = withTimeout(5_000) {
            val frames = mutableListOf<ChatUiState>()
            val (vm, store) = withContext(mainDispatcher) {
                createViewModel(chat.server, "first", api = chat.api, draftDebounceMs = 700L).also { (vm, _) ->
                    vm.viewModelScope.launch(Dispatchers.Unconfined) {
                        vm.state.collect { if (it.loaded) frames += it }
                    }
                }
            }
            vm.state.first { it.loaded }
            val job = requireNotNull(vm.viewModelScope.coroutineContext[Job])
            withContext(mainDispatcher) {
                block(vm, frames)
                store.clear()
            }
            job.join()
            requireNotNull(flushScope.coroutineContext[Job]).children.toList().joinAll()
        }

        visit { vm, frames ->
            assertEquals(listOf(firstId), frames.first().view.promptReceipts)
            assertEquals("", frames.first().draft)
            assertTrue(frames.first().view.streaming != null)
            vm.onDraftChange(next)
            assertEquals(next, vm.state.value.draft)
            assertTrue(vm.state.value.running)
            assertFalse(vm.state.value.awaitingResponse)
            assertEquals(listOf("PUT /api/sessions/first/draft", "POST /api/sessions/first/prompt"), chat.writes)
            vm.send(null)
            assertTrue(vm.state.value.sending)
            val accepted = vm.state.first { !it.sending }
            assertNull(accepted.error)
            assertEquals("", accepted.draft)
        }
        val secondId = requireNotNull(queued.single().requestId)
        assertTrue(secondId.isNotBlank() && secondId != firstId)
        assertEquals(PromptBody(text = next, requestId = secondId, timeZone = java.time.ZoneId.systemDefault().id), queued.single())
        val reopened = mutableListOf<ChatUiState>()
        visit { vm, frames ->
            val firstFrame = frames.first()
            vm.refresh()
            vm.state.first { it.readingGeneration != firstFrame.readingGeneration }
            reopened.addAll(frames)
        }
        streamGate.countDown()
        assertTrue(reopened.size >= 2)
        reopened.forEach { state ->
            assertTrue(state.running)
            assertEquals(listOf(firstId, secondId), state.view.promptReceipts)
            assertEquals(listOf(next), state.view.queue.steering)
            assertTrue(state.view.queue.followUp.isEmpty())
        }
        assertEquals(listOf(chat.text, chat.text, chat.text), snapshots)
        assertEquals(listOf("PUT /api/sessions/first/draft") + List(2) { "POST /api/sessions/first/prompt" }, chat.writes)
        assertEquals("first loaded composer after the main send while running", "", reopened.first().draft)
        assertTrue("accepted first draft resurfaced after refresh", reopened.all { it.draft.isEmpty() })
    }

    private fun deliverySnapshot(id: String, receipt: String? = null): String = """{
        "session":{"id":"$id","title":"Chat","project":"alpha"},
        "draft":"old prompt",
        "cursor":"e1:1",
        "view":{"promptReceipts":${if (receipt == null) "[]" else "[\"$receipt\"]"}}
    }"""

    private fun receipt(id: String) = "id: e1:2\ndata: {\"type\":\"bangent_prompt_taken\",\"requestId\":\"$id\"}\n\n"

    private fun promptBody(request: RecordedRequest): PromptBody = AppPreferences.json.decodeFromString(request.body!!.utf8())

    private fun ambiguousResponse(): MockResponse = MockResponse.Builder().code(502).body("Upstream connection closed").build()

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

    private fun newHttpClient(listener: EventListener = EventListener.NONE): OkHttpClient = OkHttpClient.Builder()
        .connectionSpecs(listOf(ConnectionSpec.CLEARTEXT)).eventListener(listener).build().also { httpClients += it }

    private fun createApi(server: MockWebServer): ApiClient {
        val http = newHttpClient()
        return ApiClient(server.url("/"), http, http, { "csrf" }) {}
    }

    private fun createViewModel(
        server: MockWebServer,
        sessionId: String,
        foreground: MutableStateFlow<Boolean> = MutableStateFlow(true),
        canFlush: () -> Boolean = { true },
        draftDebounceMs: Long = 50L,
        draftRetryInitialMs: Long = 50L,
        onSessionArchived: (SessionSummaryDto) -> Unit = {},
        deliveryBackoff: List<Long> = listOf(1, 1, 1, 1),
        api: ApiClient = createApi(server),
    ): Pair<ChatViewModel, ViewModelStore> {
        val store = ViewModelStore().also { stores += it }
        val factory = object : ViewModelProvider.Factory {
            @Suppress("UNCHECKED_CAST")
            override fun <T : ViewModel> create(modelClass: Class<T>): T = ChatViewModel(
                api = api,
                sessionId = sessionId,
                flushScope = flushScope,
                foreground = foreground,
                canFlush = canFlush,
                text = { id, args ->
                    when (id) {
                        R.string.attachment_pick_unreadable, R.string.attachment_pick_too_large,
                        R.string.attachment_pick_count, R.string.attachment_pick_item -> "res:$id:${args.joinToString()}"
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
                deliveryBackoff = deliveryBackoff,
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
