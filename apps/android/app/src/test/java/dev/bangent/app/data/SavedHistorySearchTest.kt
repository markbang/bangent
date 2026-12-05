package dev.bangent.app.data

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import mockwebserver3.MockResponse
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class SavedHistorySearchTest {
    @Test
    fun `a later segment keeps the original scan boundary and resolves the exact older occurrence`() = runBlocking {
        HistoryHttp().use { http ->
            val calls = AtomicInteger()
            val appended = CompletableDeferred<Unit>()
            http.handle { request ->
                when (request.url.encodedPath) {
                    "/api/sessions/thread/search" -> {
                        val n = calls.incrementAndGet()
                        val body = request.body!!.utf8()
                        assertTrue(body.contains("\"query\":\" Needle \""))
                        assertTrue(body.contains("\"view\":\"summary\""))
                        assertEquals("POST", request.method)
                        assertEquals(null, request.url.query)
                        assertEquals("csrf-test", request.headers["x-csrf-token"])
                        assertEquals("bangent_session=test", request.headers["cookie"])
                        assertEquals(http.origin, request.headers["origin"])
                        assertEquals("${http.origin}/", request.headers["referer"])
                        if (n == 1) assertFalse(body.contains("cursor"))
                        else assertTrue(body.contains("\"cursor\":\"opaque${n - 1}\""))
                        if (n <= 32) jsonAnswer(searchBatch(next = "opaque$n")) else {
                            assertTrue(appended.isCompleted)
                            jsonAnswer(searchBatch(hit(17, 2, 7, 6, occurrence = 1)))
                        }
                    }
                    "/api/sessions/thread/history" -> {
                        assertEquals("hist-a:18", request.url.queryParameter("before"))
                        assertEquals("hist-a", request.url.queryParameter("traceEpoch"))
                        assertEquals("summary", request.url.queryParameter("trace"))
                        jsonAnswer(page("hist-a:16", user("context"), """{"role":"user","content":[{"type":"text","text":"prefix"},{"type":"image","mimeType":"image/png","data":"AA"},{"type":"text","text":"Needle needle"}]}"""))
                    }
                    else -> error("Unexpected URL: ${request.url}")
                }
            }
            val search = SessionHistorySearch(http.api, "thread", this)
            search.observeSnapshot(testAnchor)
            search.changeQuery(" Needle ")
            val paused = search.await(SearchPhase.Paused)
            assertTrue(paused.hits.isEmpty())
            assertFalse(paused.noMatches)
            assertEquals(32, calls.get())
            // A normal append leaves the same version installed in the chat while the old scan is paused.
            appended.complete(Unit)
            search.observeSnapshot(testAnchor.copy())
            search.continueSearch()
            val complete = search.await(SearchPhase.Complete)
            assertEquals(1, complete.segment)
            assertEquals(33, calls.get())
            val second = complete.hits.single()
            assertEquals(1, second.matchIndex)
            search.select(second)
            val location = search.awaitLocation()
            assertEquals(16L, location.base)
            assertEquals("m17", location.focus.expand.blockId)
            assertEquals(TextMatchRange(7, 13), location.focus.sourceRange)
            assertEquals(TextMatchRange(14, 20), location.focus.displayRange)
            assertEquals(34, http.requests.get())
        }
    }

    @Test
    fun `the hit cap keeps spillover from the terminal page without restarting the scan`() = runBlocking {
        HistoryHttp().use { http ->
            http.handle { request ->
                if (!request.body!!.utf8().contains("cursor")) jsonAnswer(searchBatch(
                    *(0 until 240).map { hit(it) }.toTypedArray(), next = "opaque-first",
                )) else jsonAnswer(searchBatch(*(240..271).map { hit(it) }.toTypedArray()))
            }
            val search = SessionHistorySearch(http.api, "thread", this)
            search.observeSnapshot(testAnchor)
            search.changeQuery("needle")
            assertEquals((0L..255).toList(), search.await(SearchPhase.Paused).hits.map { it.messageIndex })
            search.continueSearch()
            assertEquals((256L..271).toList(), search.await(SearchPhase.Complete).hits.map { it.messageIndex })
            assertEquals(2, http.requests.get())
        }
    }

    @Test
    fun `a changed or cold server refreshes the anchor but never automatically reruns the query`() = runBlocking {
        for ((status, code, problem) in listOf(
            Triple(409, "stale-cursor", HistoryProblem.Changed),
            Triple(503, "pi-unavailable", HistoryProblem.NotReady),
        )) HistoryHttp().use { http ->
            val calls = AtomicInteger()
            http.handle { request ->
                when (request.url.encodedPath) {
                    "/api/sessions/thread/search" -> {
                        val n = calls.incrementAndGet()
                        if (n == 1 && status == 409) jsonAnswer(searchBatch(hit(3), next = "resume"))
                        else if (n <= if (status == 409) 2 else 1) jsonAnswer("""{"error":{"code":"$code"}}""", status)
                        else {
                            assertFalse(request.body!!.utf8().contains("cursor"))
                            jsonAnswer(searchBatch(hit(10, epoch = "hist-b"), epoch = "hist-b"))
                        }
                    }
                    "/api/sessions/thread" -> {
                        assertEquals("summary", request.url.queryParameter("trace"))
                        jsonAnswer(snapshot(epoch = "hist-b", hostCursor = "host-b:997"))
                    }
                    else -> error("Unexpected URL: ${request.url}")
                }
            }
            val search = SessionHistorySearch(http.api, "thread", this)
            search.observeSnapshot(testAnchor)
            search.changeQuery("needle")
            val refreshed = search.await(SearchPhase.Retry)
            assertEquals(problem, refreshed.problem)
            assertEquals("hist-b", refreshed.traceEpoch)
            assertTrue(refreshed.hits.isEmpty())
            assertEquals(if (status == 409) 3 else 2, http.requests.get())
            search.retry()
            assertEquals(10L, search.await(SearchPhase.Complete).hits.single().messageIndex)
        }
    }

    @Test
    fun `changing a query and a selection cancels their live HTTP calls and discards their state`() = runBlocking {
        HistoryHttp().use { http ->
            val oldQuery = CompletableDeferred<Unit>()
            val oldSelection = CompletableDeferred<Unit>()
            http.handle { request ->
                when (request.url.encodedPath) {
                    "/api/sessions/thread/search" -> if (request.body!!.utf8().contains("old")) {
                        oldQuery.complete(Unit)
                        delayed(searchBatch(hit(21)))
                    } else jsonAnswer(searchBatch(hit(4, length = 3), hit(5, length = 3)))
                    "/api/sessions/thread/history" -> if (request.url.queryParameter("before") == "hist-a:5") {
                        oldSelection.complete(Unit)
                        delayed(page("hist-a:4", user("new")))
                    } else jsonAnswer(page("hist-a:5", user("new")))
                    else -> error("Unexpected URL: ${request.url}")
                }
            }
            val search = SessionHistorySearch(http.api, "thread", this)
            search.observeSnapshot(testAnchor)
            search.changeQuery("never sent")
            search.changeQuery("old")
            withTimeout(5000) { oldQuery.await() }
            search.changeQuery("new")
            val hits = search.await(SearchPhase.Complete).hits
            assertEquals(listOf(4L, 5L), hits.map { it.messageIndex })
            search.select(hits.first())
            withTimeout(5000) { oldSelection.await() }
            search.select(hits.last())
            assertEquals(5L, search.awaitLocation().hit.messageIndex)
            assertEquals(2, http.cancelled.get())
            search.cancel()
            assertEquals(HistorySearchState(), search.state.value)
            assertEquals(4, http.requests.get())
        }
    }

    @Test
    fun `a session owner can cancel pending work and version replacement invalidates selection`() = runBlocking {
        HistoryHttp().use { http ->
            val locating = CompletableDeferred<Unit>()
            http.handle { request ->
                if (request.url.encodedPath.endsWith("/history")) {
                    locating.complete(Unit)
                    delayed(page(null, user("needle")))
                } else jsonAnswer(searchBatch(hit(0)))
            }
            val search = SessionHistorySearch(http.api, "thread", this)
            search.observeSnapshot(testAnchor)
            search.changeQuery("needle")
            search.select(search.await(SearchPhase.Complete).hits.single())
            withTimeout(5000) { locating.await() }
            search.observeSnapshot(testAnchor.copy(traceEpoch = "hist-b"))
            val state = search.await(SearchPhase.Retry)
            assertEquals("hist-b", state.traceEpoch)
            assertEquals(HistorySelection.None, state.selection)
            assertTrue(state.hits.isEmpty())
            assertEquals(1, http.cancelled.get())
            search.cancel()
            assertEquals(HistorySearchState(), search.state.value)
            assertEquals(2, http.requests.get())
        }
    }

    @Test
    fun `a repeated opaque cursor fails instead of looping or claiming search completion`() = runBlocking {
        HistoryHttp().use { http ->
            http.handle { jsonAnswer(searchBatch(next = "same")) }
            val search = SessionHistorySearch(http.api, "thread", this)
            search.observeSnapshot(testAnchor)
            search.changeQuery("needle")
            assertEquals(HistoryProblem.InvalidResponse, search.await(SearchPhase.Failed).problem)
            assertEquals(2, http.requests.get())
        }
    }

    private suspend fun SessionHistorySearch.await(phase: SearchPhase) = withTimeout(7000) { state.first { it.phase == phase } }

    private suspend fun SessionHistorySearch.awaitLocation() = withTimeout(7000) {
        (state.first { it.selection is HistorySelection.Located }.selection as HistorySelection.Located).location
    }
}

internal fun delayed(body: String): MockResponse = MockResponse.Builder()
    .body(body).bodyDelay(2, TimeUnit.SECONDS).build()
