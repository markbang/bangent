package dev.bangent.app.ui.sessions

import androidx.lifecycle.ViewModelStore
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dev.bangent.app.R
import dev.bangent.app.data.ApiClient
import dev.bangent.app.data.AppFailure
import dev.bangent.app.data.ProjectDto
import dev.bangent.app.data.ReconnectBackoff
import dev.bangent.app.data.SessionListEvent
import dev.bangent.app.data.SessionSummaryDto
import dev.bangent.app.data.SseEvent
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.ExecutorCoroutineDispatcher
import kotlinx.coroutines.Job
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import okhttp3.ConnectionSpec
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

@OptIn(ExperimentalCoroutinesApi::class)
class SessionsViewModelTest {
    private lateinit var mainDispatcher: ExecutorCoroutineDispatcher
    private val stores = mutableListOf<ViewModelStore>()
    private val viewModelJobs = mutableListOf<Job>()
    private val servers = mutableListOf<MockWebServer>()
    private val httpClients = mutableListOf<OkHttpClient>()
    private val latches = mutableListOf<CountDownLatch>()

    @Before
    fun setUp() {
        mainDispatcher = Executors.newSingleThreadExecutor().asCoroutineDispatcher()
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
    fun `search ignores selected project scope and matches across all projects and display names`() {
        val state = SessionsUiState(
            loading = false,
            project = "alpha",
            projects = listOf(
                ProjectDto(id = "alpha", name = "Alpha App"),
                ProjectDto(id = "beta", name = "Payments"),
            ),
            sessions = listOf(
                SessionSummaryDto(id = "s1", title = "Fix login", project = "alpha", updatedAt = 100),
                SessionSummaryDto(id = "s2", title = "Deploy pipeline", project = "beta", updatedAt = 300),
                SessionSummaryDto(id = "s3", title = "Deploy checklist", project = "alpha", updatedAt = 200),
                SessionSummaryDto(id = "s4", title = "Archived deploy", project = "beta", archived = true, updatedAt = 400),
            ),
        )

        // Without a query, only the selected project's non-archived chats appear.
        assertEquals(listOf("s3", "s1"), state.visible.map { it.id })

        // With a query, project scope is ignored and matches span every project (still respecting showArchived).
        val searched = state.copy(query = "deploy")
        assertEquals(listOf("s2", "s3"), searched.visible.map { it.id })

        // Searching by project display name also finds chats in another project.
        val byProjectName = state.copy(query = "payments")
        assertEquals(listOf("s2"), byProjectName.visible.map { it.id })

        // Enabling showArchived surfaces archived matches as well.
        val withArchived = searched.copy(showArchived = true)
        assertEquals(listOf("s4", "s2", "s3"), withArchived.visible.map { it.id })
    }

    @Test
    fun `session list SSE backs off exponentially, pauses in background, and resets on resume`() = runTest {
        val active = MutableStateFlow(true)
        val attemptTimes = mutableListOf<Long>()
        val reconnecting = mutableListOf<Boolean>()
        val seenEvents = mutableListOf<SessionListEvent>()
        var resumes = 0
        var attempts = 0
        var closedOnBackground = false

        val job = launch {
            followSessionListEvents(
                backoff = ReconnectBackoff(initialMs = 1_500L, maxMs = 15_000L, jitterRatio = 0.0),
                active = active,
                onReconnecting = { reconnecting += it },
                onResume = { resumes++ },
                events = {
                    attempts++
                    attemptTimes += currentTime
                    when (attempts) {
                        1, 2, 3 -> flow { throw AppFailure.Unreachable }
                        4 -> callbackFlow {
                            send(SseEvent("1", """{"type":"remove","id":"s1"}"""))
                            awaitClose { closedOnBackground = true }
                        }
                        else -> flow { throw AppFailure.Unauthorized }
                    }
                },
                onEvent = { seenEvents += it },
            )
        }

        // Attempt 1 fails at 0 -> 1500ms -> Attempt 2 fails at 1500 -> 3000ms -> Attempt 3 fails at 4500 -> waits 6000ms.
        runCurrent()
        advanceTimeBy(1_500L)
        runCurrent()
        advanceTimeBy(3_000L)
        runCurrent()
        assertEquals(listOf(0L, 1_500L, 4_500L), attemptTimes)
        assertTrue(reconnecting.last())

        // Background mid-backoff: stops retrying for 60s and hides reconnecting strip.
        advanceTimeBy(1_000L)
        active.value = false
        runCurrent()
        assertFalse(reconnecting.last())
        advanceTimeBy(60_000L)
        runCurrent()
        assertEquals(listOf(0L, 1_500L, 4_500L), attemptTimes)

        // Foreground: resumes immediately at 65_500ms, calls onResume, resets backoff, delivers event.
        active.value = true
        runCurrent()
        assertEquals(1, resumes)
        assertEquals(listOf(0L, 1_500L, 4_500L, 65_500L), attemptTimes)
        assertEquals(listOf("remove"), seenEvents.map { it.type })
        assertFalse(reconnecting.last())

        // Background cancels open stream; foreground resumes and terminates cleanly on 401.
        active.value = false
        runCurrent()
        assertTrue(closedOnBackground)
        active.value = true
        runCurrent()
        job.join()
        assertEquals(2, resumes)
        assertEquals(5, attempts)
    }

    @Test
    fun `deleting selected project resets scope, removes its chats, and merges archived pages without duplicates`() = runBlocking {
        val deletedProjects = ConcurrentHashMap.newKeySet<String>()
        val failLoad = AtomicBoolean(false)
        val allowLiveEvent = CountDownLatch(1).also { latches += it }
        val livePayload = "data: {\"type\":\"upsert\",\"session\":{\"id\":\"s-live\",\"title\":\"Live\",\"project\":\"beta\",\"updatedAt\":500}}\n\n"
        val server = startServer { request ->
            val accept = request.headers["Accept"].orEmpty()
            val path = request.url.encodedPath
            when {
                path == "/api/sessions" && accept.contains("text/event-stream") -> {
                    allowLiveEvent.await(5, TimeUnit.SECONDS)
                    sseResponse(livePayload)
                }
                path == "/api/sessions" && request.method == "GET" -> {
                    val builder = MockResponse.Builder()
                    when {
                        failLoad.get() ->
                            builder.code(500).body("""{"error":{"code":"internal","message":""}}""")
                        request.url.queryParameter("archived") == "1" ->
                            builder.body(
                                """{"sessions":[
                                    {"id":"s2","title":"Beta duplicate","project":"beta","updatedAt":200},
                                    {"id":"s-arch","title":"Old chat","project":"beta","archived":true,"updatedAt":50}
                                ]}""",
                            )
                        request.url.queryParameter("before") == "c2" ->
                            builder.body("""{"sessions":[{"id":"s-more","title":"Page 2","project":"beta","updatedAt":25}]}""")
                        else -> {
                            val alphaSessions = if ("alpha" in deletedProjects) "" else """{"id":"s1","title":"Alpha chat","project":"alpha","updatedAt":100},"""
                            builder.body("""{"sessions":[$alphaSessions{"id":"s2","title":"Beta chat","project":"beta","updatedAt":200}],"nextCursor":"c2"}""")
                        }
                    }.build()
                }
                path == "/api/projects" && request.method == "GET" ->
                    MockResponse.Builder().body("""{"projects":[{"id":"alpha","name":"Alpha"},{"id":"beta","name":"Beta"}]}""").build()
                path == "/api/projects/alpha" && request.method == "DELETE" -> {
                    deletedProjects += "alpha"
                    MockResponse.Builder().code(204).build()
                }
                else -> MockResponse.Builder().code(404).build()
            }
        }

        val vm = withContext(mainDispatcher) { createViewModel(server) }
        withTimeout(5_000) {
            vm.state.first { !it.loading && it.projects.size == 2 && it.sessions.map { s -> s.id }.toSet() == setOf("s1", "s2") }
        }
        allowLiveEvent.countDown()
        val loaded = withTimeout(5_000) {
            vm.state.first { it.sessions.any { s -> s.id == "s-live" } }
        }
        assertEquals(setOf("s1", "s2", "s-live"), loaded.sessions.map { it.id }.toSet())

        // Select alpha, then delete alpha -> scope resets to null and alpha sessions disappear.
        withContext(mainDispatcher) {
            vm.setProject("alpha")
            assertEquals("alpha", vm.state.value.project)
            vm.deleteProject("alpha")
        }
        val afterDelete = withTimeout(5_000) {
            vm.state.first { it.project == null && it.projects.none { p -> p.id == "alpha" } && it.sessions.none { s -> s.project == "alpha" } }
        }
        assertNull(afterDelete.project)
        assertEquals(listOf("beta"), afterDelete.projects.map { it.id })

        // Enabling archived merges without duplicate IDs.
        withContext(mainDispatcher) { vm.setShowArchived(true) }
        val withArchived = withTimeout(5_000) {
            vm.state.first { it.showArchived && it.sessions.any { s -> s.id == "s-arch" } }
        }
        assertEquals(withArchived.sessions.size, withArchived.sessions.map { it.id }.toSet().size)

        // Load more appends page 2 and clears cursor.
        withContext(mainDispatcher) { vm.loadMore() }
        val withMore = withTimeout(5_000) {
            vm.state.first { !it.loadingMore && it.sessions.any { s -> s.id == "s-more" } }
        }
        assertNull(withMore.nextCursor)

        // Empty server error message resolves localized fallback resource instead of hardcoded English.
        failLoad.set(true)
        withContext(mainDispatcher) { vm.refresh() }
        val failed = withTimeout(5_000) {
            vm.state.first { it.error != null }
        }
        assertEquals("res:error_load_chats", failed.error)
    }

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
        foreground: MutableStateFlow<Boolean> = MutableStateFlow(true),
    ): SessionsViewModel {
        val http = OkHttpClient.Builder().connectionSpecs(listOf(ConnectionSpec.CLEARTEXT)).build().also { httpClients += it }
        val api = ApiClient(server.url("/"), http, http, { "csrf" }) {}
        val store = ViewModelStore().also { stores += it }
        val factory = object : ViewModelProvider.Factory {
            @Suppress("UNCHECKED_CAST")
            override fun <T : ViewModel> create(modelClass: Class<T>): T = SessionsViewModel(
                api = api,
                foreground = foreground,
                text = { id ->
                    when (id) {
                        R.string.error_load_chats -> "res:error_load_chats"
                        R.string.error_unreachable -> "res:unreachable"
                        else -> "res:$id"
                    }
                },
                backoffFactory = { ReconnectBackoff(initialMs = 50L, maxMs = 200L, jitterRatio = 0.0) },
            ) as T
        }
        val vm = ViewModelProvider(store, factory)[SessionsViewModel::class.java]
        vm.viewModelScope.coroutineContext[Job]?.let { viewModelJobs += it }
        return vm
    }
}
