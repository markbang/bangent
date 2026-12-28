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
import kotlinx.coroutines.channels.Channel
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
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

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

    @Test
    fun deleteProjectThenOpenArchiveHomeFirst() = archiveRace {
        deleteAndExpand()
        returnHome()
        assertArchivePending()
        returnArchive()
        checkExpandedAndPaginate()
    }

    @Test
    fun deleteProjectThenOpenArchiveArchiveFirst() = archiveRace {
        deleteAndExpand()
        returnArchive()
        returnHome()
        checkExpandedAndPaginate()
    }

    @Test
    fun loadMoreImmediatelyAfterExpansionUsesTheRefreshedCursor() = archiveRace {
        deleteAndExpand()
        returnArchive()
        withContext(mainDispatcher) {
            assertEquals("c1", vm.state.value.nextCursor)
            vm.loadMore()
            assertTrue(vm.state.value.loadingMore)
        }
        releaseHome.countDown()
        checkNextPage()
    }

    @Test
    fun closingArchiveBeforeEitherResponseKeepsItClosed() = archiveRace {
        deleteAndExpand()
        withContext(mainDispatcher) { vm.setShowArchived(false) }
        returnHome()
        releaseArchive.countDown()
        val closed = settled()
        assertFalse(closed.showArchived)
        assertTrue(closed.archivedVisible.isEmpty())
        assertEquals(listOf("s2"), closed.visible.map { it.id })
        assertEquals(2, closed.effectiveArchivedCount)
    }

    @Test
    fun projectSwitchBeforeLateHomeKeepsTheNewScope() = archiveRace {
        deleteAndExpand()
        returnArchive()
        withContext(mainDispatcher) { vm.setProject("gamma") }
        returnHome()
        val scoped = settled()
        assertEquals("gamma", scoped.project)
        assertTrue(scoped.showArchived)
        assertTrue(scoped.activeVisible.isEmpty() && scoped.archivedVisible.isEmpty())
        withContext(mainDispatcher) { vm.setProject("beta") }
        assertEquals(listOf("s2", "s-arch"), vm.state.value.visible.map { it.id })
    }

    @Test
    fun newSearchExcludesBothLatePages() = archiveRace {
        deleteAndExpand()
        withContext(mainDispatcher) { vm.setQuery("needle") }
        expectPage("search", "q" to "needle")
        expectPage("archive search", "archived" to "1", "q" to "needle")
        vm.state.first { it.archivedVisible.singleOrNull()?.id == "match" }
        releaseHome.countDown()
        releaseArchive.countDown()
        val searched = settled()
        assertTrue(searched.showArchived)
        assertEquals("needle", searched.query)
        assertEquals(listOf("match"), searched.sessions.map { it.id })
        assertNull(searched.nextCursor)
    }

    @Test
    fun paginationStartedBeforeDeletionCannotBringTheProjectBack() = archiveRace {
        withContext(mainDispatcher) { vm.loadMore() }
        expectPage("previous", "before" to "c1")
        deleteAndExpand()
        returnArchive()
        returnHome()
        releasePrevious.countDown()
        checkExpandedAndPaginate()
    }

    private fun archiveRace(check: suspend ArchiveRace.() -> Unit) = runBlocking {
        val race = withContext(mainDispatcher) { ArchiveRace() }
        withTimeout(5_000) {
            race.vm.state.first { !it.loading && it.projects.size == 3 && it.sessions.map { s -> s.id }.toSet() == setOf("s1", "s2") }
        }
        withTimeout(5_000) { race.check() }
        assertTrue(race.requests.tryReceive().isFailure)
    }

    private inner class ArchiveRace {
        private val deleted = AtomicBoolean(false)
        val requests = Channel<RecordedRequest>(Channel.UNLIMITED)
        val releaseHome = CountDownLatch(1).also { latches += it }
        val releaseArchive = CountDownLatch(1).also { latches += it }
        val releasePrevious = CountDownLatch(1).also { latches += it }
        private val server = startServer { request ->
            val path = request.url.encodedPath
            when {
                path == "/api/projects" && request.method == "GET" -> MockResponse.Builder()
                    .body("""{"projects":[{"id":"alpha","name":"Alpha"},{"id":"beta","name":"Beta"},{"id":"gamma","name":"Gamma"}]}""").build()
                path == "/api/projects/alpha" && request.method == "DELETE" -> {
                    deleted.set(true)
                    MockResponse.Builder().code(204).build()
                }
                path == "/api/sessions" && request.headers["Accept"] == "text/event-stream" -> sseResponse(": keepalive\n\n")
                path == "/api/sessions" && !deleted.get() && request.url.queryParameter("before") == null -> MockResponse.Builder().body(
                    """{"sessions":[
                        {"id":"s1","title":"Alpha chat","project":"alpha","updatedAt":100},
                        {"id":"s2","title":"Beta chat","project":"beta","updatedAt":200}
                    ],"nextCursor":"c1","archivedCount":2}""",
                ).build()
                path == "/api/sessions" -> {
                    requests.trySend(request)
                    val archived = request.url.queryParameter("archived") == "1"
                    val before = request.url.queryParameter("before")
                    val gate = when {
                        before == "c1" -> releasePrevious
                        archived -> releaseArchive
                        else -> releaseHome
                    }
                    val response = MockResponse.Builder()
                    when {
                        request.url.queryParameter("q") == "needle" -> response.body(
                            if (archived) """{"sessions":[{"id":"match","title":"needle","project":"beta","archived":true}],"archivedCount":1}"""
                            else """{"sessions":[],"archivedCount":1}""",
                        )
                        !gate.await(5, TimeUnit.SECONDS) -> response.code(504)
                        before == "c1" -> response.body("""{"sessions":[{"id":"old","project":"alpha"}]}""")
                        archived -> response.body(
                            """{"sessions":[
                                {"id":"s2","title":"Beta duplicate","project":"beta","updatedAt":200},
                                {"id":"s-arch","title":"Old chat","project":"beta","archived":true,"updatedAt":50},
                                {"id":"s-arch","title":"Duplicate","project":"beta","archived":true,"updatedAt":50}
                            ],"archivedCount":1}""",
                        )
                        before == "c2" -> response.body(
                            """{"sessions":[{"id":"s-more","title":"Page 2","project":"beta","updatedAt":25}]}""",
                        )
                        else -> response.body(
                            """{"sessions":[{"id":"s2","title":"Beta refreshed","project":"beta","updatedAt":200}],"nextCursor":"c2","archivedCount":2}""",
                        )
                    }.build()
                }
                else -> MockResponse.Builder().code(404).build()
            }
        }
        val vm = createViewModel(server)
        private val scope = vm.viewModelScope.coroutineContext[Job]!!
        private val background = scope.children.toSet()

        suspend fun expectPage(name: String, vararg params: Pair<String, String>) {
            val request = requests.receive()
            assertEquals("GET", request.method)
            val query = request.url.queryParameterNames.associateWith { request.url.queryParameter(it) }
            assertEquals(name, 1 + params.size, request.url.querySize)
            assertEquals(name, mapOf("limit" to "100", *params), query)
        }

        suspend fun deleteAndExpand() {
            withContext(mainDispatcher) {
                vm.setProject("alpha")
                assertEquals(listOf("s1"), vm.state.value.activeVisible.map { it.id })
                vm.deleteProject("alpha")
            }
            expectPage("home")
            withContext(mainDispatcher) {
                val state = vm.state.value
                assertNull(state.project)
                assertEquals(listOf("beta", "gamma"), state.projects.map { it.id })
                assertEquals(listOf("s2"), state.sessions.map { it.id })
                vm.setShowArchived(true)
            }
            expectPage("archive", "archived" to "1")
            assertArchivePending()
        }

        fun assertArchivePending() {
            val state = vm.state.value
            assertTrue(state.showArchived && state.archivedLoading)
            assertTrue(state.archivedVisible.isEmpty())
            assertEquals(2, state.effectiveArchivedCount)
        }

        suspend fun returnHome() {
            releaseHome.countDown()
            val home = vm.state.first { it.nextCursor == "c2" }
            assertEquals("Beta refreshed", home.sessions.single { it.id == "s2" }.title)
            if (home.project == null) assertEquals(listOf("s2"), home.activeVisible.map { it.id })
        }

        suspend fun returnArchive() {
            releaseArchive.countDown()
            val expanded = vm.state.first { it.showArchived && it.sessions.any { s -> s.id == "s-arch" } }
            assertEquals(listOf("s-arch"), expanded.archivedVisible.map { it.id })
            assertFalse(expanded.archivedLoading)
            assertEquals(1, expanded.effectiveArchivedCount)
        }

        suspend fun settled(): SessionsUiState {
            // Wait for all page work, excluding the long-lived SSE listener.
            scope.children.filterNot { it in background }.toList().forEach { it.join() }
            val state = vm.state.value
            assertNull(state.error)
            assertFalse(state.loading || state.refreshing || state.loadingMore || state.archivedLoading)
            assertTrue(state.sessions.none { it.project == "alpha" })
            return state
        }

        suspend fun checkExpandedAndPaginate() {
            val state = settled()
            assertNull(state.project)
            assertTrue(state.showArchived)
            assertEquals(listOf("s2"), state.activeVisible.map { it.id })
            assertEquals("Beta refreshed", state.activeVisible.single().title)
            assertEquals(state.sessions.size, state.sessions.map { it.id }.toSet().size)
            assertEquals("c2", state.nextCursor)
            assertEquals("archive after both responses", listOf("s-arch"), state.archivedVisible.map { it.id })
            assertEquals(1, state.effectiveArchivedCount)

            withContext(mainDispatcher) { vm.loadMore() }
            checkNextPage()
        }

        suspend fun checkNextPage() {
            expectPage("next", "before" to "c2")
            val more = settled()
            assertNull(more.nextCursor)
            assertTrue(more.showArchived)
            assertEquals(listOf("s2", "s-more"), more.activeVisible.map { it.id })
            assertEquals("Beta refreshed", more.activeVisible.first().title)
            assertEquals(listOf("s-arch"), more.archivedVisible.map { it.id })
            assertEquals(1, more.effectiveArchivedCount)
        }
    }

    @Test
    fun `archived count, optimistic restore with rollback, and cross-screen sync stay consistent`() = runBlocking {
        val patchStarted = CountDownLatch(1).also { latches += it }
        val releasePatch = CountDownLatch(1).also { latches += it }
        val allowUpsert = CountDownLatch(1).also { latches += it }
        val patchAttempts = AtomicInteger(0)
        val failNextPatch = AtomicBoolean(false)

        val server = startServer { request ->
            val path = request.url.encodedPath
            when {
                path == "/api/projects" -> MockResponse.Builder().body("""{"root":"/w","projects":[{"id":"alpha","name":"Alpha"}]}""").build()
                path == "/api/sessions" && request.headers["Accept"] == "text/event-stream" -> {
                    allowUpsert.await(5, TimeUnit.SECONDS)
                    sseResponse(
                        """data: {"type":"upsert","session":{"id":"s-arch-1","title":"Archived 1 synced","project":"alpha","archived":false,"updatedAt":550}}""" + "\n\n",
                    )
                }
                path == "/api/sessions" && request.url.queryParameter("archived") == "1" -> MockResponse.Builder().body(
                    """
                    {
                      "sessions": [
                        {"id":"s-arch-1","title":"Archived 1","project":"alpha","archived":true,"updatedAt":150},
                        {"id":"s-arch-2","title":"Archived 2","project":"alpha","archived":true,"updatedAt":100}
                      ],
                      "nextCursor": null,
                      "archivedCount": 2
                    }
                    """.trimIndent(),
                ).build()
                path == "/api/sessions" -> MockResponse.Builder().body(
                    """
                    {
                      "sessions": [
                        {"id":"s-live-1","title":"Live 1","project":"alpha","archived":false,"updatedAt":300}
                      ],
                      "nextCursor": null,
                      "archivedCount": 2
                    }
                    """.trimIndent(),
                ).build()
                path == "/api/sessions/s-arch-1" && request.method == "PATCH" -> {
                    patchAttempts.incrementAndGet()
                    patchStarted.countDown()
                    releasePatch.await(5, TimeUnit.SECONDS)
                    MockResponse.Builder().body(
                        """{"session":{"id":"s-arch-1","title":"Archived 1","project":"alpha","archived":false,"updatedAt":500}}""",
                    ).build()
                }
                path == "/api/sessions/s-arch-2" && request.method == "PATCH" -> {
                    if (failNextPatch.get()) {
                        MockResponse.Builder().code(500).body("""{"error":{"code":"boom","message":""}}""").build()
                    } else {
                        MockResponse.Builder().body(
                            """{"session":{"id":"s-arch-2","title":"Archived 2","project":"alpha","archived":false,"updatedAt":510}}""",
                        ).build()
                    }
                }
                else -> MockResponse.Builder().code(404).build()
            }
        }

        val vm = withContext(mainDispatcher) { createViewModel(server) }
        val initial = withTimeout(5_000) { vm.state.first { !it.loading && it.effectiveArchivedCount == 2 } }
        assertEquals(listOf("s-live-1"), initial.activeVisible.map { it.id })
        assertTrue(initial.archivedVisible.isEmpty())

        // Expand archived section -> loads archived rows without losing active list.
        withContext(mainDispatcher) { vm.setShowArchived(true) }
        val expanded = withTimeout(5_000) {
            vm.state.first { it.showArchived && !it.archivedLoading && it.archivedVisible.size == 2 }
        }
        assertEquals(2, expanded.effectiveArchivedCount)
        assertEquals(listOf("s-arch-1", "s-arch-2"), expanded.archivedVisible.map { it.id })

        // Optimistic restore updates lists & count immediately and guards duplicate taps.
        withContext(mainDispatcher) {
            vm.archive("s-arch-1", false)
            vm.archive("s-arch-1", false)
        }
        assertTrue(patchStarted.await(5, TimeUnit.SECONDS))
        val optimistic = vm.state.value
        assertEquals(1, optimistic.effectiveArchivedCount)
        assertTrue("s-arch-1" in optimistic.archivingIds)
        assertTrue(optimistic.activeVisible.any { it.id == "s-arch-1" })
        assertTrue(optimistic.archivedVisible.none { it.id == "s-arch-1" })

        releasePatch.countDown()
        val settled = withTimeout(5_000) { vm.state.first { "s-arch-1" !in it.archivingIds } }
        assertEquals(1, patchAttempts.get())
        assertEquals(1, settled.effectiveArchivedCount)

        // Matching SSE upsert does not double-decrement archivedCount.
        allowUpsert.countDown()
        val afterUpsert = withTimeout(5_000) {
            vm.state.first { it.activeVisible.firstOrNull()?.title == "Archived 1 synced" }
        }
        assertEquals(1, afterUpsert.effectiveArchivedCount)

        // Failed restore rolls back item & count and surfaces localized error.
        failNextPatch.set(true)
        withContext(mainDispatcher) { vm.archive("s-arch-2", false) }
        val rolledBack = withTimeout(5_000) { vm.state.first { it.error != null && "s-arch-2" !in it.archivingIds } }
        assertEquals("res:error_restore_chat", rolledBack.error)
        assertEquals(1, rolledBack.effectiveArchivedCount)
        assertEquals(listOf("s-arch-2"), rolledBack.archivedVisible.map { it.id })

        // Cross-screen update from ChatViewModel syncs active/archived lists and count idempotently.
        val restoredFromChat = SessionSummaryDto(
            id = "s-arch-2",
            title = "Archived 2",
            project = "alpha",
            archived = false,
            updatedAt = 600,
        )
        withContext(mainDispatcher) {
            vm.applySessionArchiveUpdate(restoredFromChat)
            vm.applySessionArchiveUpdate(restoredFromChat)
        }
        val synced = vm.state.value
        assertEquals(0, synced.effectiveArchivedCount)
        assertTrue(synced.archivedVisible.isEmpty())
        assertEquals("s-arch-2", synced.activeVisible.first().id)
    }

    @Test
    fun `concurrent refresh preserves in-flight optimistic archive and converges on success and rollback`() = runBlocking {
        val archivePatchStarted = CountDownLatch(1).also { latches += it }
        val releaseArchivePatch = CountDownLatch(1).also { latches += it }
        val failPatchStarted = CountDownLatch(1).also { latches += it }
        val releaseFailPatch = CountDownLatch(1).also { latches += it }
        val allowUpsert = CountDownLatch(1).also { latches += it }
        val listCalls = AtomicInteger(0)

        val server = startServer { request ->
            val path = request.url.encodedPath
            when {
                path == "/api/projects" -> MockResponse.Builder()
                    .body("""{"root":"/w","projects":[{"id":"alpha","name":"Alpha"}]}""")
                    .build()

                path == "/api/sessions" && request.headers["Accept"] == "text/event-stream" -> {
                    allowUpsert.await(5, TimeUnit.SECONDS)
                    sseResponse(
                        """data: {"type":"upsert","session":{"id":"s1","title":"Session 1","project":"alpha","archived":true,"updatedAt":500}}""" + "\n\n",
                    )
                }

                path == "/api/sessions" -> when (listCalls.incrementAndGet()) {
                    1 -> MockResponse.Builder().body(
                        """
                        {
                          "sessions": [
                            {"id":"s1","title":"Session 1","project":"alpha","archived":false,"updatedAt":300},
                            {"id":"s2","title":"Session 2","project":"alpha","archived":false,"updatedAt":200}
                          ],
                          "nextCursor": null,
                          "archivedCount": 1
                        }
                        """.trimIndent(),
                    ).build()

                    2 -> MockResponse.Builder().body(
                        """
                        {
                          "sessions": [
                            {"id":"s3","title":"Session 3","project":"alpha","archived":false,"updatedAt":400},
                            {"id":"s1","title":"Session 1 refreshed","project":"alpha","archived":false,"updatedAt":300},
                            {"id":"s2","title":"Session 2","project":"alpha","archived":false,"updatedAt":200}
                          ],
                          "nextCursor": null,
                          "archivedCount": 1
                        }
                        """.trimIndent(),
                    ).build()

                    else -> MockResponse.Builder().body(
                        """
                        {
                          "sessions": [
                            {"id":"s3","title":"Session 3","project":"alpha","archived":false,"updatedAt":400},
                            {"id":"s2","title":"Session 2 refreshed","project":"alpha","archived":false,"updatedAt":200}
                          ],
                          "nextCursor": null,
                          "archivedCount": 2
                        }
                        """.trimIndent(),
                    ).build()
                }

                path == "/api/sessions/s1" && request.method == "PATCH" -> {
                    archivePatchStarted.countDown()
                    releaseArchivePatch.await(5, TimeUnit.SECONDS)
                    MockResponse.Builder().body(
                        """{"session":{"id":"s1","title":"Session 1","project":"alpha","archived":true,"updatedAt":500}}""",
                    ).build()
                }

                path == "/api/sessions/s2" && request.method == "PATCH" -> {
                    failPatchStarted.countDown()
                    releaseFailPatch.await(5, TimeUnit.SECONDS)
                    MockResponse.Builder().code(500).body("""{"error":{"code":"boom","message":""}}""").build()
                }

                else -> MockResponse.Builder().code(404).build()
            }
        }

        val vm = withContext(mainDispatcher) { createViewModel(server) }
        val initial = withTimeout(5_000) { vm.state.first { !it.loading && it.activeVisible.size == 2 } }
        assertEquals(1, initial.effectiveArchivedCount)

        // Start archiving s1; PATCH stays in-flight.
        withContext(mainDispatcher) { vm.archive("s1", true) }
        assertTrue(archivePatchStarted.await(5, TimeUnit.SECONDS))
        assertEquals(listOf("s2"), vm.state.value.activeVisible.map { it.id })
        assertEquals(2, vm.state.value.effectiveArchivedCount)
        assertTrue("s1" in vm.state.value.archivingIds)

        // Concurrent refresh returns stale server state where s1 is still active, plus new session s3.
        withContext(mainDispatcher) { vm.refresh() }
        val afterConcurrentRefresh = withTimeout(5_000) {
            vm.state.first { !it.loading && !it.refreshing && it.activeVisible.any { s -> s.id == "s3" } }
        }
        // In-flight optimistic archive for s1 must survive the refresh without bouncing back.
        assertEquals(listOf("s3", "s2"), afterConcurrentRefresh.activeVisible.map { it.id })
        assertTrue("s1" in afterConcurrentRefresh.archivingIds)
        assertEquals(2, afterConcurrentRefresh.effectiveArchivedCount)

        // Release s1 PATCH to succeed; state converges and matching SSE upsert must not double-count.
        releaseArchivePatch.countDown()
        val convergedSuccess = withTimeout(5_000) { vm.state.first { "s1" !in it.archivingIds } }
        assertEquals(listOf("s3", "s2"), convergedSuccess.activeVisible.map { it.id })
        assertEquals(2, convergedSuccess.effectiveArchivedCount)

        allowUpsert.countDown()
        val afterUpsert = withTimeout(5_000) {
            vm.state.first { state -> state.sessions.any { it.id == "s1" && it.updatedAt == 500L } }
        }
        assertEquals(2, afterUpsert.effectiveArchivedCount)

        // Start archiving s2 (will fail) and trigger a concurrent refresh while in-flight.
        withContext(mainDispatcher) { vm.archive("s2", true) }
        assertTrue(failPatchStarted.await(5, TimeUnit.SECONDS))
        assertEquals(listOf("s3"), vm.state.value.activeVisible.map { it.id })
        assertEquals(3, vm.state.value.effectiveArchivedCount)

        withContext(mainDispatcher) { vm.refresh() }
        val duringFailRefresh = withTimeout(5_000) {
            vm.state.first { !it.loading && !it.refreshing && it.sessions.any { s -> s.id == "s2" && s.title == "Session 2 refreshed" } }
        }
        assertEquals(listOf("s3"), duringFailRefresh.activeVisible.map { it.id })
        assertEquals(3, duringFailRefresh.effectiveArchivedCount)
        assertTrue("s2" in duringFailRefresh.archivingIds)

        // Release s2 PATCH to fail; s2 rolls back cleanly to active and archivedCount returns to 2.
        releaseFailPatch.countDown()
        val rolledBack = withTimeout(5_000) { vm.state.first { it.error != null && "s2" !in it.archivingIds } }
        assertEquals("res:error_archive_chat", rolledBack.error)
        assertEquals(listOf("s3", "s2"), rolledBack.activeVisible.map { it.id })
        assertEquals(2, rolledBack.effectiveArchivedCount)
    }

    @Test
    fun `rapid undo while archive is in-flight reverses optimistically and executes in order`() = runBlocking {
        val firstPatchStarted = CountDownLatch(1).also { latches += it }
        val releaseFirstPatch = CountDownLatch(1).also { latches += it }
        val patchBodies = CopyOnWriteArrayList<String>()

        val server = startServer { request ->
            val path = request.url.encodedPath
            when {
                path == "/api/projects" -> MockResponse.Builder()
                    .body("""{"root":"/w","projects":[{"id":"alpha","name":"Alpha"}]}""")
                    .build()

                path == "/api/sessions" && request.headers["Accept"] == "text/event-stream" ->
                    sseResponse(": keepalive\n\n")

                path == "/api/sessions" -> MockResponse.Builder().body(
                    """
                    {
                      "sessions": [
                        {"id":"s1","title":"Session 1","project":"alpha","archived":false,"updatedAt":300}
                      ],
                      "nextCursor": null,
                      "archivedCount": 0
                    }
                    """.trimIndent(),
                ).build()

                path == "/api/sessions/s1" && request.method == "PATCH" -> {
                    val body = request.body?.utf8().orEmpty()
                    patchBodies += body
                    val archived = body.contains("true")
                    if (archived) {
                        firstPatchStarted.countDown()
                        releaseFirstPatch.await(5, TimeUnit.SECONDS)
                    }
                    MockResponse.Builder().body(
                        """{"session":{"id":"s1","title":"Session 1","project":"alpha","archived":$archived,"updatedAt":400}}""",
                    ).build()
                }

                else -> MockResponse.Builder().code(404).build()
            }
        }

        val vm = withContext(mainDispatcher) { createViewModel(server) }
        withTimeout(5_000) { vm.state.first { !it.loading && it.activeVisible.size == 1 } }

        withContext(mainDispatcher) { vm.archive("s1", true) }
        assertTrue(firstPatchStarted.await(5, TimeUnit.SECONDS))
        assertTrue(vm.state.value.activeVisible.isEmpty())
        assertEquals(1, vm.state.value.effectiveArchivedCount)

        // User taps Undo immediately while the archive PATCH is still in-flight.
        withContext(mainDispatcher) { vm.archive("s1", false) }
        assertEquals(listOf("s1"), vm.state.value.activeVisible.map { it.id })
        assertEquals(0, vm.state.value.effectiveArchivedCount)
        assertTrue("s1" in vm.state.value.archivingIds)

        releaseFirstPatch.countDown()
        val settled = withTimeout(5_000) { vm.state.first { "s1" !in it.archivingIds } }
        assertEquals(listOf("s1"), settled.activeVisible.map { it.id })
        assertEquals(0, settled.effectiveArchivedCount)
        assertEquals(2, patchBodies.size)
        assertTrue(patchBodies[0].contains("true"))
        assertTrue(patchBodies[1].contains("false"))
    }

    @Test
    fun `ack posts the delivered id even off list and only clears that result`() = runBlocking {
        val calls = CopyOnWriteArrayList<String>()
        val server = startServer { request ->
            val path = request.url.encodedPath
            when {
                path == "/api/projects" -> MockResponse.Builder().body("""{"projects":[]}""").build()
                path == "/api/sessions" && request.headers["Accept"] == "text/event-stream" -> sseResponse(": keepalive\n\n")
                path == "/api/sessions" -> MockResponse.Builder().body(
                    """{"sessions":[{"id":"s1","waiting":true,"result":{"id":"new","outcome":"error"}}]}""",
                ).build()
                path.endsWith("/result/ack") -> {
                    calls += "${request.method} $path ${request.body?.utf8()}"
                    MockResponse.Builder().code(204).build()
                }
                else -> MockResponse.Builder().code(404).build()
            }
        }
        val foreground = MutableStateFlow(false)
        val vm = withContext(mainDispatcher) { createViewModel(server, foreground) }
        withTimeout(5_000) { vm.state.first { !it.loading } }
        withContext(mainDispatcher) {
            vm.ackResult("s1", "background")
            foreground.value = true
        }
        suspend fun ack(session: String, result: String) {
            val jobs = withContext(mainDispatcher) {
                val scope = vm.viewModelScope.coroutineContext[Job]!!
                val before = scope.children.toSet()
                vm.ackResult(session, result)
                scope.children.filterNot { it in before }.toList()
            }
            withTimeout(5_000) { jobs.forEach { it.join() } }
        }
        ack("s2", "off-list")
        ack("s1", "old")
        assertEquals("new", vm.state.value.sessions.single().result?.id)
        ack("s1", "new")
        assertNull(vm.state.value.sessions.single().result)
        assertTrue(vm.state.value.sessions.single().waiting)
        assertEquals(listOf(
            """POST /api/sessions/s2/result/ack {"resultId":"off-list"}""",
            """POST /api/sessions/s1/result/ack {"resultId":"old"}""",
            """POST /api/sessions/s1/result/ack {"resultId":"new"}""",
        ), calls.toList())
    }

    @Test
    fun `delete removes the chat at once and Undo restores it after the delete lands`() = runBlocking {
        val deleteStarted = CountDownLatch(1).also { latches += it }
        val releaseDelete = CountDownLatch(1).also { latches += it }
        val calls = CopyOnWriteArrayList<String>()
        val server = startServer { request ->
            val path = request.url.encodedPath
            when {
                path == "/api/projects" -> MockResponse.Builder().body("""{"root":"/w","projects":[{"id":"alpha","name":"Alpha"}]}""").build()
                path == "/api/sessions" && request.headers["Accept"] == "text/event-stream" -> sseResponse(": keepalive\n\n")
                path == "/api/sessions" -> MockResponse.Builder()
                    .body("""{"sessions":[{"id":"s1","title":"Session 1","project":"alpha","updatedAt":300}],"nextCursor":null}""")
                    .build()
                path == "/api/sessions/s1" && request.method == "DELETE" -> {
                    calls += "delete"
                    deleteStarted.countDown()
                    releaseDelete.await(5, TimeUnit.SECONDS)
                    MockResponse.Builder().body("""{"ok":true}""").build()
                }
                path == "/api/sessions/s1/restore" && request.method == "POST" -> {
                    calls += "restore"
                    MockResponse.Builder().body("""{"session":{"id":"s1","title":"Session 1","project":"alpha","updatedAt":300}}""").build()
                }
                else -> MockResponse.Builder().code(404).build()
            }
        }
        val vm = withContext(mainDispatcher) { createViewModel(server) }
        withTimeout(5_000) { vm.state.first { !it.loading && it.activeVisible.size == 1 } }

        withContext(mainDispatcher) { vm.delete("s1") }
        assertTrue(vm.state.value.activeVisible.isEmpty())
        assertEquals("s1", vm.state.value.deletedId)
        assertTrue(deleteStarted.await(5, TimeUnit.SECONDS))

        withContext(mainDispatcher) { vm.restoreDeleted() }
        assertEquals(null, vm.state.value.deletedId)
        releaseDelete.countDown()
        val restored = withTimeout(5_000) { vm.state.first { it.activeVisible.isNotEmpty() } }
        assertEquals(listOf("s1"), restored.activeVisible.map { it.id })
        assertEquals(listOf("delete", "restore"), calls.toList())
    }

    @Test
    fun `Undo for a deleted chat runs out on its own, wherever it was shown`() = runBlocking {
        val calls = CopyOnWriteArrayList<String>()
        val server = startServer { request ->
            val path = request.url.encodedPath
            when {
                path == "/api/projects" -> MockResponse.Builder().body("""{"root":"/w","projects":[{"id":"alpha","name":"Alpha"}]}""").build()
                path == "/api/sessions" && request.headers["Accept"] == "text/event-stream" -> sseResponse(": keepalive\n\n")
                path == "/api/sessions" -> MockResponse.Builder()
                    .body("""{"sessions":[{"id":"s1","title":"Session 1","project":"alpha","updatedAt":300}],"nextCursor":null}""")
                    .build()
                path == "/api/sessions/s1" && request.method == "DELETE" -> MockResponse.Builder().body("""{"ok":true}""").build()
                path == "/api/sessions/s1/restore" -> {
                    calls += "restore"
                    MockResponse.Builder().code(404).build()
                }
                else -> MockResponse.Builder().code(404).build()
            }
        }
        val vm = withContext(mainDispatcher) { createViewModel(server, deleteUndoMs = 200) }
        withTimeout(5_000) { vm.state.first { !it.loading && it.activeVisible.size == 1 } }

        withContext(mainDispatcher) { vm.delete("s1") }
        assertEquals("s1", vm.state.value.deletedId)
        withTimeout(5_000) { vm.state.first { it.deletedId == null } }

        withContext(mainDispatcher) { vm.restoreDeleted() }
        assertTrue(calls.isEmpty())
        assertTrue(vm.state.value.activeVisible.isEmpty())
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
        deleteUndoMs: Long = DELETE_UNDO_MS,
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
                        R.string.error_archive_chat -> "res:error_archive_chat"
                        R.string.error_restore_chat -> "res:error_restore_chat"
                        R.string.error_unreachable -> "res:unreachable"
                        else -> "res:$id"
                    }
                },
                backoffFactory = { ReconnectBackoff(initialMs = 50L, maxMs = 200L, jitterRatio = 0.0) },
                deleteUndoMs = deleteUndoMs,
            ) as T
        }
        val vm = ViewModelProvider(store, factory)[SessionsViewModel::class.java]
        vm.viewModelScope.coroutineContext[Job]?.let { viewModelJobs += it }
        return vm
    }
}
