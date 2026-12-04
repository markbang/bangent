package dev.bangent.app.ui.chat

import dev.bangent.app.data.AppFailure
import dev.bangent.app.data.ReconnectBackoff
import dev.bangent.app.data.SseEvent
import dev.bangent.app.data.string
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class SessionEventsTest {
    @Test
    fun `bangent_moved stops the old stream and navigates to the new session without reconnecting`() = runTest {
        val cursors = mutableListOf<String?>()
        val seenRecords = mutableListOf<String?>()
        val moved = mutableListOf<String?>()
        var resets = 0

        followSessionEvents(
            initialCursor = "e1:5",
            retryDelayMs = 100L,
            events = { cursor ->
                cursors += cursor
                flow {
                    emit(SseEvent("e1:6", """{"type":"agent_start"}"""))
                    emit(SseEvent("e1:7", """{"type":"bangent_moved","sessionId":"s-new"}"""))
                    emit(SseEvent("e1:8", """{"type":"agent_end"}"""))
                }
            },
            onRecord = { seenRecords += it.string("type") },
            onReset = {
                resets++
                ResetResult.Stop
            },
            onMoved = { moved += it },
            onUnauthorized = {},
            onMissing = {},
        )

        assertEquals(listOf("e1:5"), cursors)
        assertEquals(listOf("agent_start"), seenRecords)
        assertEquals(listOf("s-new"), moved)
        assertEquals(0, resets)
    }

    @Test
    fun `bangent_reset reloads the snapshot and reconnects with the fresh cursor`() = runTest {
        val cursors = mutableListOf<String?>()
        val moved = mutableListOf<String?>()
        var resets = 0

        followSessionEvents(
            initialCursor = "e1:1",
            retryDelayMs = 100L,
            events = { cursor ->
                cursors += cursor
                flow {
                    if (cursor == "e1:1") {
                        emit(SseEvent(null, """{"type":"bangent_reset"}"""))
                    } else {
                        emit(SseEvent("e2:2", """{"type":"bangent_moved","sessionId":"s-done"}"""))
                    }
                }
            },
            onRecord = {},
            onReset = {
                resets++
                ResetResult.Continue("e2:0")
            },
            onMoved = { moved += it },
            onUnauthorized = {},
            onMissing = {},
        )

        assertEquals(1, resets)
        assertEquals(listOf("e1:1", "e2:0"), cursors)
        assertEquals(listOf("s-done"), moved)
    }

    @Test
    fun `transient reset failure retries onReset before reconnecting to events`() = runTest {
        val cursors = mutableListOf<String?>()
        val moved = mutableListOf<String?>()
        var resets = 0

        followSessionEvents(
            initialCursor = "e1:1",
            retryDelayMs = 100L,
            events = { cursor ->
                cursors += cursor
                flow {
                    if (cursor == "e1:1") {
                        throw AppFailure.Http(409, "stale-cursor", "reload")
                    } else {
                        emit(SseEvent("e2:1", """{"type":"bangent_moved","sessionId":"s-next"}"""))
                    }
                }
            },
            onRecord = {},
            onReset = {
                resets++
                if (resets == 1) ResetResult.Retry else ResetResult.Continue("e2:0")
            },
            onMoved = { moved += it },
            onUnauthorized = {},
            onMissing = {},
        )

        assertEquals(2, resets)
        assertEquals(listOf("e1:1", "e2:0"), cursors)
        assertEquals(listOf("s-next"), moved)
    }

    @Test
    fun `404 and 401 stop the stream without reconnecting`() = runTest {
        var missing = false
        var missingAttempts = 0
        followSessionEvents(
            initialCursor = "e1:1",
            retryDelayMs = 100L,
            events = {
                missingAttempts++
                flow { throw AppFailure.Http(404, "not-found", "gone") }
            },
            onRecord = {},
            onReset = { ResetResult.Stop },
            onMoved = {},
            onUnauthorized = {},
            onMissing = { missing = true },
        )
        assertTrue(missing)
        assertEquals(1, missingAttempts)

        var unauthorized = false
        var authAttempts = 0
        followSessionEvents(
            initialCursor = "e1:1",
            retryDelayMs = 100L,
            events = {
                authAttempts++
                flow { throw AppFailure.Unauthorized }
            },
            onRecord = {},
            onReset = { ResetResult.Stop },
            onMoved = {},
            onUnauthorized = { unauthorized = true },
            onMissing = {},
        )
        assertTrue(unauthorized)
        assertEquals(1, authAttempts)
    }

    @Test
    fun `cancelling followSessionEvents promptly closes the upstream stream without reconnecting`() = runTest {
        var attempts = 0
        var closed = false
        val started = CompletableDeferred<Unit>()

        val job = launch {
            followSessionEvents(
                initialCursor = "e1:1",
                retryDelayMs = 100L,
                events = {
                    attempts++
                    callbackFlow {
                        started.complete(Unit)
                        awaitClose { closed = true }
                    }
                },
                onRecord = {},
                onReset = { ResetResult.Stop },
                onMoved = {},
                onUnauthorized = {},
                onMissing = {},
            )
        }

        started.await()
        assertFalse(closed)

        job.cancel()
        advanceUntilIdle()
        assertTrue(closed)
        assertEquals(1, attempts)
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class FileCheckQueueTest {
    @Test
    fun `paths queued while a batch is in flight are all drained in follow-up batches`() = runTest {
        val gate1 = CompletableDeferred<Set<String>>()
        val gate2 = CompletableDeferred<Set<String>>()
        val requests = mutableListOf<List<String>>()
        val resolved = linkedMapOf<String, Boolean>()

        val queue = FileCheckQueue(
            scope = this,
            batchSize = 200,
            debounceMs = 50L,
            check = { batch ->
                requests += batch
                when (requests.size) {
                    1 -> gate1.await()
                    2 -> gate2.await()
                    else -> batch.toSet()
                }
            },
            onResolved = { resolved.putAll(it) },
        )

        queue.enqueue("a.kt", resolved)
        advanceTimeBy(50L)
        runCurrent()
        assertEquals(listOf(listOf("a.kt")), requests)

        // Enqueue multiple paths concurrently while batch 1 is still in flight.
        queue.enqueue("b.kt", resolved)
        queue.enqueue("c.kt", resolved)
        queue.enqueue("a.kt", resolved) // already in flight, must not duplicate

        gate1.complete(setOf("a.kt"))
        runCurrent()
        assertEquals(listOf(listOf("a.kt"), listOf("b.kt", "c.kt")), requests)

        // Queue another path while batch 2 is in flight.
        queue.enqueue("d.kt", resolved)
        gate2.complete(setOf("b.kt"))
        advanceUntilIdle()

        assertEquals(listOf(listOf("a.kt"), listOf("b.kt", "c.kt"), listOf("d.kt")), requests)
        assertEquals(mapOf("a.kt" to true, "b.kt" to true, "c.kt" to false, "d.kt" to true), resolved)
    }

    @Test
    fun `recheck while a batch is in flight drains afterward and respects batch limits`() = runTest {
        val gate = CompletableDeferred<Set<String>>()
        val requests = mutableListOf<List<String>>()
        val resolved = linkedMapOf<String, Boolean>()

        val queue = FileCheckQueue(
            scope = this,
            batchSize = 2,
            debounceMs = 50L,
            check = { batch ->
                requests += batch
                if (requests.size == 1) gate.await() else batch.toSet()
            },
            onResolved = { resolved.putAll(it) },
        )

        queue.recheck(listOf("p1", "p2", "p3"))
        runCurrent()
        assertEquals(listOf(listOf("p1", "p2")), requests)

        // Recheck p1 (in flight) and p4 while batch 1 is running.
        queue.recheck(listOf("p1", "p4"))
        gate.complete(emptySet())
        advanceUntilIdle()

        assertEquals(listOf(listOf("p1", "p2"), listOf("p3", "p1"), listOf("p4")), requests)
        assertEquals(mapOf("p1" to true, "p2" to false, "p3" to true, "p4" to true), resolved)
    }

    @Test
    fun `a failed batch does not strand newly queued paths and clear drops stale results`() = runTest {
        val requests = mutableListOf<List<String>>()
        val resolved = linkedMapOf<String, Boolean>()
        val gate = CompletableDeferred<Set<String>>()

        val queue = FileCheckQueue(
            scope = this,
            batchSize = 1,
            debounceMs = 0L,
            check = { batch ->
                requests += batch
                when (batch.single()) {
                    "bad" -> throw AppFailure.Unreachable
                    "stale" -> gate.await()
                    else -> batch.toSet()
                }
            },
            onResolved = { resolved.putAll(it) },
        )

        queue.enqueue("bad", resolved)
        queue.enqueue("good", resolved)
        advanceUntilIdle()
        assertEquals(listOf(listOf("bad"), listOf("good")), requests)
        assertEquals(mapOf("good" to true), resolved)

        queue.enqueue("stale", resolved)
        runCurrent()
        queue.clear()
        gate.complete(setOf("stale"))
        advanceUntilIdle()
        assertFalse(resolved.containsKey("stale"))
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class DraftSaverTest {
    @Test
    fun `skips redundant saves when draft is unchanged from server or last save`() = runTest {
        val saved = mutableListOf<String>()
        val saver = DraftSaver(scope = this, debounceMs = 700L, save = { saved += it })

        // Before snapshot loads, closing must not overwrite the server's draft.
        saver.flushOnClose(this, "")
        advanceUntilIdle()
        assertTrue(saved.isEmpty())

        // Initial snapshot sync issues no PUT, and closing unchanged issues no PUT.
        saver.syncFromServer("hello")
        saver.onChange("hello")
        advanceTimeBy(1000L)
        runCurrent()
        saver.flushOnClose(this, "hello")
        advanceUntilIdle()
        assertTrue(saved.isEmpty())

        // Editing saves once after debounce; repeating the same text or closing skips PUT.
        saver.onChange("hello world")
        advanceTimeBy(700L)
        runCurrent()
        assertEquals(listOf("hello world"), saved)

        saver.onChange("hello world")
        advanceTimeBy(1000L)
        runCurrent()
        saver.flushOnClose(this, "hello world")
        advanceUntilIdle()
        assertEquals(listOf("hello world"), saved)
    }

    @Test
    fun `reverting back to the last saved draft before debounce cancels the save`() = runTest {
        val saved = mutableListOf<String>()
        val saver = DraftSaver(scope = this, debounceMs = 700L, save = { saved += it })
        saver.syncFromServer("initial")

        saver.onChange("initial edit")
        advanceTimeBy(300L)
        saver.onChange("initial")
        advanceTimeBy(1000L)
        runCurrent()

        assertTrue(saved.isEmpty())
    }

    @Test
    fun `flushing empty draft after send skips PUT when server already has empty, but clears after a saved or in-flight draft`() = runTest {
        val saved = mutableListOf<String>()
        val saver = DraftSaver(scope = this, debounceMs = 700L, save = { saved += it })
        saver.syncFromServer("")

        // User types and sends before debounce fires: server never received text, so flushNow("") skips PUT.
        saver.onChange("quick")
        advanceTimeBy(200L)
        saver.cancelPending()
        saver.flushNow("")
        assertTrue(saved.isEmpty())

        // User types, debounce saves it, then sends: flushNow("") must clear server draft.
        saver.onChange("saved draft")
        advanceTimeBy(700L)
        runCurrent()
        assertEquals(listOf("saved draft"), saved)
        saver.cancelPending()
        saver.flushNow("")
        assertEquals(listOf("saved draft", ""), saved)

        // If a PUT is already in flight when cancelled, flushNow("") still clears to stay consistent with the server.
        val gate = CompletableDeferred<Unit>()
        val inFlightSaved = mutableListOf<String>()
        val racing = DraftSaver(scope = this, debounceMs = 100L, save = { text ->
            inFlightSaved += text
            if (text == "racing") gate.await()
        })
        racing.syncFromServer("")
        racing.onChange("racing")
        advanceTimeBy(100L)
        runCurrent()
        assertEquals(listOf("racing"), inFlightSaved)
        racing.cancelPending()
        racing.flushNow("")
        assertEquals(listOf("racing", ""), inFlightSaved)
    }

    @Test
    fun `a failed save leaves the draft dirty so a later flush retries`() = runTest {
        var attempts = 0
        val saved = mutableListOf<String>()
        val saver = DraftSaver(scope = this, debounceMs = 100L, save = { text ->
            attempts++
            if (attempts == 1) throw AppFailure.Unreachable
            saved += text
        })
        saver.syncFromServer("")

        saver.onChange("unsaved")
        advanceTimeBy(100L)
        runCurrent()
        assertTrue(saved.isEmpty())
        assertTrue(saver.isDirty("unsaved"))

        saver.flushOnClose(this, "unsaved")
        advanceUntilIdle()
        assertEquals(listOf("unsaved"), saved)
        assertFalse(saver.isDirty("unsaved"))
    }

    @Test
    fun `edits made before the first snapshot loads are preserved and persisted on debounce or close`() = runTest {
        val saved = mutableListOf<String>()
        val saver = DraftSaver(scope = this, debounceMs = 700L, save = { saved += it })

        // First snapshot is requested while the draft is still empty.
        val firstSnapshot = saver.snapshotToken()

        // User edits before the snapshot returns; snapshot arrives before debounce fires.
        saver.onChange("early draft")
        advanceTimeBy(200L)
        assertFalse(saver.applyServerSnapshot(firstSnapshot, serverDraft = "older server draft", currentDraft = "early draft"))
        assertTrue(saver.isDirty("early draft"))

        // Pending debounced save still runs and persists the local edit.
        advanceTimeBy(500L)
        runCurrent()
        assertEquals(listOf("early draft"), saved)
        assertFalse(saver.isDirty("early draft"))

        // If snapshot never loads at all and the user leaves after editing, flushOnClose persists the edit.
        val offlineSaved = mutableListOf<String>()
        val offline = DraftSaver(scope = this, debounceMs = 700L, save = { offlineSaved += it })
        offline.onChange("offline edit")
        advanceTimeBy(200L)
        offline.flushOnClose(this, "offline edit")
        advanceUntilIdle()
        assertEquals(listOf("offline edit"), offlineSaved)
    }

    @Test
    fun `a snapshot requested before an edit does not clobber newer local text even after save completes`() = runTest {
        val saved = mutableListOf<String>()
        val saver = DraftSaver(scope = this, debounceMs = 100L, save = { saved += it })

        val initialToken = saver.snapshotToken()
        assertTrue(saver.applyServerSnapshot(initialToken, serverDraft = "v1", currentDraft = ""))

        // A refresh snapshot starts while the server still has "v1".
        val staleToken = saver.snapshotToken()

        // User edits to "v2" and the save completes before the refresh snapshot returns.
        saver.onChange("v2")
        advanceTimeBy(100L)
        runCurrent()
        assertEquals(listOf("v2"), saved)
        assertFalse(saver.isDirty("v2"))

        // Late snapshot carrying "v1" must not clobber "v2" or force a redundant save on close.
        assertFalse(saver.applyServerSnapshot(staleToken, serverDraft = "v1", currentDraft = "v2"))
        saver.flushOnClose(this, "v2")
        advanceUntilIdle()
        assertEquals(listOf("v2"), saved)

        // A fresh snapshot requested after the completed save can adopt a newer server draft.
        val freshToken = saver.snapshotToken()
        assertTrue(saver.applyServerSnapshot(freshToken, serverDraft = "v3 from web", currentDraft = "v2"))
        saver.flushOnClose(this, "v3 from web")
        advanceUntilIdle()
        assertEquals(listOf("v2"), saved)
    }

    @Test
    fun `clearing a loaded or saved draft persists empty text and resists stale snapshots`() = runTest {
        val saved = mutableListOf<String>()
        val saver = DraftSaver(scope = this, debounceMs = 100L, save = { saved += it })

        val initialToken = saver.snapshotToken()
        assertTrue(saver.applyServerSnapshot(initialToken, serverDraft = "existing", currentDraft = ""))

        // A snapshot requested before clearing must not resurrect "existing" after the user clears it.
        val staleToken = saver.snapshotToken()
        saver.onChange("")
        advanceTimeBy(100L)
        runCurrent()
        assertEquals(listOf(""), saved)
        assertFalse(saver.applyServerSnapshot(staleToken, serverDraft = "existing", currentDraft = ""))

        // Closing after clearing already saved "" issues no redundant PUT.
        saver.flushOnClose(this, "")
        advanceUntilIdle()
        assertEquals(listOf(""), saved)
    }

    @Test
    fun `a snapshot started while a draft save is debouncing or in flight does not clobber the saved edit`() = runTest {
        var serverDraft = "v1"
        var localDraft = ""
        val saved = mutableListOf<String>()
        var saveStarted: CompletableDeferred<Unit>? = null
        var saveGate: CompletableDeferred<Unit>? = null

        val saver = DraftSaver(scope = this, debounceMs = 700L, save = { text ->
            saveStarted?.complete(Unit)
            saveGate?.await()
            serverDraft = text
            saved += text
        })

        // Initial load adopts server draft.
        val initialToken = saver.snapshotToken()
        assertTrue(saver.applyServerSnapshot(initialToken, serverDraft = serverDraft, currentDraft = localDraft))
        localDraft = serverDraft
        assertEquals("v1", localDraft)

        // 1. User edits to "v2"; snapshot starts during debounce and reads old "v1" before save runs.
        localDraft = "v2"
        saver.onChange(localDraft)
        val debounceSnapshotGate = CompletableDeferred<Unit>()
        var debounceSnapshotRead: String? = null
        val debounceSnapshotJob = launch {
            val token = saver.snapshotToken()
            val fetched = serverDraft
            debounceSnapshotRead = fetched
            debounceSnapshotGate.await()
            if (saver.applyServerSnapshot(token, serverDraft = fetched, currentDraft = localDraft)) {
                localDraft = fetched
            }
        }
        runCurrent()
        assertEquals("v1", debounceSnapshotRead)

        // Debounce fires and save("v2") completes before the snapshot returns.
        advanceTimeBy(700L)
        runCurrent()
        assertEquals("v2", serverDraft)
        assertEquals(listOf("v2"), saved)
        assertFalse(saver.isDirty(localDraft))

        // Late snapshot carrying "v1" arrives after save completion; local "v2" must survive.
        debounceSnapshotGate.complete(Unit)
        debounceSnapshotJob.join()
        assertEquals("v2", localDraft)

        // 2. User edits to "v3"; debounce fires so save("v3") is in flight while snapshot reads old "v2".
        val inFlightSaveStarted = CompletableDeferred<Unit>()
        val inFlightSaveGate = CompletableDeferred<Unit>()
        saveStarted = inFlightSaveStarted
        saveGate = inFlightSaveGate

        localDraft = "v3"
        saver.onChange(localDraft)
        advanceTimeBy(700L)
        runCurrent()
        assertTrue(inFlightSaveStarted.isCompleted)
        assertEquals("v2", serverDraft)

        val inFlightSnapshotGate = CompletableDeferred<Unit>()
        var inFlightSnapshotRead: String? = null
        val inFlightSnapshotJob = launch {
            val token = saver.snapshotToken()
            val fetched = serverDraft
            inFlightSnapshotRead = fetched
            inFlightSnapshotGate.await()
            if (saver.applyServerSnapshot(token, serverDraft = fetched, currentDraft = localDraft)) {
                localDraft = fetched
            }
        }
        runCurrent()
        assertEquals("v2", inFlightSnapshotRead)

        // In-flight save("v3") completes before the snapshot returns.
        inFlightSaveGate.complete(Unit)
        runCurrent()
        assertEquals("v3", serverDraft)
        assertEquals(listOf("v2", "v3"), saved)
        assertFalse(saver.isDirty(localDraft))

        // Late snapshot carrying "v2" arrives after save completion; local "v3" must survive.
        inFlightSnapshotGate.complete(Unit)
        inFlightSnapshotJob.join()
        assertEquals("v3", localDraft)

        // 3. After save completes, a fresh snapshot still observes a newer draft edited on web.
        serverDraft = "v4 from web"
        val freshToken = saver.snapshotToken()
        assertTrue(saver.applyServerSnapshot(freshToken, serverDraft = serverDraft, currentDraft = localDraft))
        localDraft = serverDraft
        assertEquals("v4 from web", localDraft)

        // Closing without further edits issues no redundant PUT.
        saveStarted = null
        saveGate = null
        saver.flushOnClose(this, localDraft)
        advanceUntilIdle()
        assertEquals(listOf("v2", "v3"), saved)
    }

    @Test
    fun `a snapshot started while clearing a draft is debouncing or in flight does not resurrect the old draft`() = runTest {
        var serverDraft = "existing"
        var localDraft = ""
        val saved = mutableListOf<String>()
        var saveStarted: CompletableDeferred<Unit>? = null
        var saveGate: CompletableDeferred<Unit>? = null

        val saver = DraftSaver(scope = this, debounceMs = 700L, save = { text ->
            saveStarted?.complete(Unit)
            saveGate?.await()
            serverDraft = text
            saved += text
        })

        // Initial load adopts "existing".
        val initialToken = saver.snapshotToken()
        assertTrue(saver.applyServerSnapshot(initialToken, serverDraft = serverDraft, currentDraft = localDraft))
        localDraft = serverDraft
        assertEquals("existing", localDraft)

        // 1. User clears draft; snapshot starts during debounce and reads old "existing".
        localDraft = ""
        saver.onChange(localDraft)
        val debounceSnapshotGate = CompletableDeferred<Unit>()
        var debounceSnapshotRead: String? = null
        val debounceSnapshotJob = launch {
            val token = saver.snapshotToken()
            val fetched = serverDraft
            debounceSnapshotRead = fetched
            debounceSnapshotGate.await()
            if (saver.applyServerSnapshot(token, serverDraft = fetched, currentDraft = localDraft)) {
                localDraft = fetched
            }
        }
        runCurrent()
        assertEquals("existing", debounceSnapshotRead)

        // Debounced clear completes before snapshot returns.
        advanceTimeBy(700L)
        runCurrent()
        assertEquals("", serverDraft)
        assertEquals(listOf(""), saved)
        assertFalse(saver.isDirty(localDraft))

        // Late snapshot carrying "existing" must not resurrect the cleared draft.
        debounceSnapshotGate.complete(Unit)
        debounceSnapshotJob.join()
        assertEquals("", localDraft)

        // 2. External update loads "again", then user clears and snapshot starts while clear PUT is in flight.
        serverDraft = "again"
        val reloadToken = saver.snapshotToken()
        assertTrue(saver.applyServerSnapshot(reloadToken, serverDraft = serverDraft, currentDraft = localDraft))
        localDraft = serverDraft
        assertEquals("again", localDraft)

        val inFlightSaveStarted = CompletableDeferred<Unit>()
        val inFlightSaveGate = CompletableDeferred<Unit>()
        saveStarted = inFlightSaveStarted
        saveGate = inFlightSaveGate

        localDraft = ""
        saver.onChange(localDraft)
        advanceTimeBy(700L)
        runCurrent()
        assertTrue(inFlightSaveStarted.isCompleted)
        assertEquals("again", serverDraft)

        val inFlightSnapshotGate = CompletableDeferred<Unit>()
        var inFlightSnapshotRead: String? = null
        val inFlightSnapshotJob = launch {
            val token = saver.snapshotToken()
            val fetched = serverDraft
            inFlightSnapshotRead = fetched
            inFlightSnapshotGate.await()
            if (saver.applyServerSnapshot(token, serverDraft = fetched, currentDraft = localDraft)) {
                localDraft = fetched
            }
        }
        runCurrent()
        assertEquals("again", inFlightSnapshotRead)

        // In-flight clear completes before snapshot returns.
        inFlightSaveGate.complete(Unit)
        runCurrent()
        assertEquals("", serverDraft)
        assertEquals(listOf("", ""), saved)
        assertFalse(saver.isDirty(localDraft))

        // Late snapshot carrying "again" must not resurrect the cleared draft.
        inFlightSnapshotGate.complete(Unit)
        inFlightSnapshotJob.join()
        assertEquals("", localDraft)

        // 3. A subsequent snapshot after the clear completes can still adopt a newer web draft.
        serverDraft = "typed on web"
        val freshToken = saver.snapshotToken()
        assertTrue(saver.applyServerSnapshot(freshToken, serverDraft = serverDraft, currentDraft = localDraft))
        localDraft = serverDraft
        assertEquals("typed on web", localDraft)

        saveStarted = null
        saveGate = null
        saver.flushOnClose(this, localDraft)
        advanceUntilIdle()
        assertEquals(listOf("", ""), saved)
    }

    @Test
    fun `transient draft save failures back off, notify after consecutive failures, and clear on recovery`() = runTest {
        var attempts = 0
        val attemptTimes = mutableListOf<Long>()
        val alerts = mutableListOf<Boolean>()
        val saved = mutableListOf<String>()

        val saver = DraftSaver(
            scope = this,
            debounceMs = 700L,
            retryInitialMs = 1_500L,
            retryMaxMs = 15_000L,
            maxAutoRetries = 3,
            failureAlertThreshold = 2,
            save = { text ->
                attempts++
                attemptTimes += currentTime
                if (attempts <= 2) throw AppFailure.Unreachable
                saved += text
            },
            onFailureStateChanged = { alerts += it },
        )
        saver.syncFromServer("")

        saver.onChange("important draft")
        advanceTimeBy(700L)
        runCurrent()
        assertEquals(1, attempts)
        assertTrue(alerts.isEmpty())

        // Retry 1 after 1500ms fails -> 2 consecutive failures triggers notice.
        advanceTimeBy(1_500L)
        runCurrent()
        assertEquals(2, attempts)
        assertEquals(listOf(true), alerts)

        // Retry 2 after 3000ms succeeds -> notice clears and draft is no longer dirty.
        advanceTimeBy(3_000L)
        runCurrent()
        assertEquals(3, attempts)
        assertEquals(listOf(700L, 2_200L, 5_200L), attemptTimes)
        assertEquals(listOf(true, false), alerts)
        assertEquals(listOf("important draft"), saved)
        assertFalse(saver.isDirty("important draft"))
    }

    @Test
    fun `flushOnClose skips saving when account is no longer active`() = runTest {
        val saved = mutableListOf<String>()
        var accountActive = true
        val saver = DraftSaver(scope = this, debounceMs = 700L, save = { saved += it })
        saver.syncFromServer("")

        saver.onChange("unsent draft")
        advanceTimeBy(200L)
        accountActive = false
        saver.flushOnClose(this, "unsent draft", canFlush = { accountActive })
        advanceUntilIdle()

        assertTrue(saved.isEmpty())
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class SessionSyncBackoffTest {
    @Test
    fun `reconnects use exponential backoff capped at 15s and reset after healthy event`() = runTest {
        val attemptTimes = mutableListOf<Long>()
        val reconnecting = mutableListOf<Boolean>()
        var attempts = 0

        val job = launch {
            followSessionEvents(
                initialCursor = "e1:1",
                retryDelayMs = 1_500L,
                maxRetryDelayMs = 15_000L,
                jitterRatio = 0.0,
                onReconnecting = { reconnecting += it },
                events = {
                    attempts++
                    attemptTimes += currentTime
                    flow {
                        when (attempts) {
                            1, 2, 3, 4, 5, 6 -> throw AppFailure.Unreachable
                            7 -> {
                                emit(SseEvent("e1:2", """{"type":"agent_start"}"""))
                                throw AppFailure.Unreachable
                            }
                            else -> emit(SseEvent("e1:3", """{"type":"bangent_moved","sessionId":"done"}"""))
                        }
                    }
                },
                onRecord = {},
                onReset = { ResetResult.Stop },
                onMoved = {},
                onUnauthorized = {},
                onMissing = {},
            )
        }

        advanceUntilIdle()
        job.join()

        // Gaps: 1500, 3000, 6000, 12000, 15000, 15000, then reset -> 1500!
        assertEquals(
            listOf(0L, 1_500L, 4_500L, 10_500L, 22_500L, 37_500L, 52_500L, 54_000L),
            attemptTimes,
        )
        assertTrue(reconnecting.contains(true))
        assertFalse(reconnecting.last())
    }

    @Test
    fun `backoff jitter stays within configured bounds`() {
        val low = ReconnectBackoff(initialMs = 1_500L, maxMs = 15_000L, jitterRatio = 0.2, randomUnit = { -1.0 })
        val high = ReconnectBackoff(initialMs = 1_500L, maxMs = 15_000L, jitterRatio = 0.2, randomUnit = { 1.0 })
        assertEquals(1_200L, low.nextDelayMs())
        assertEquals(1_800L, high.nextDelayMs())
        assertEquals(2_400L, low.nextDelayMs())
        assertEquals(3_600L, high.nextDelayMs())
        low.reset()
        assertEquals(1_200L, low.nextDelayMs())
    }

    @Test
    fun `backgrounding pauses reconnect loop and returning to foreground resets backoff immediately`() = runTest {
        val active = MutableStateFlow(true)
        val attemptTimes = mutableListOf<Long>()
        val reconnecting = mutableListOf<Boolean>()
        var attempts = 0
        var closedOnBackground = false

        val job = launch {
            followSessionEvents(
                initialCursor = "e1:1",
                retryDelayMs = 1_500L,
                maxRetryDelayMs = 15_000L,
                jitterRatio = 0.0,
                active = active,
                onReconnecting = { reconnecting += it },
                events = {
                    attempts++
                    attemptTimes += currentTime
                    when (attempts) {
                        1, 2 -> flow { throw AppFailure.Unreachable }
                        3 -> callbackFlow {
                            send(SseEvent("e1:2", """{"type":"agent_start"}"""))
                            awaitClose { closedOnBackground = true }
                        }
                        else -> flow {
                            emit(SseEvent("e1:3", """{"type":"bangent_moved","sessionId":"done"}"""))
                        }
                    }
                },
                onRecord = {},
                onReset = { ResetResult.Stop },
                onMoved = {},
                onUnauthorized = {},
                onMissing = {},
            )
        }

        // Attempt 1 fails at 0 -> waits 1500ms; attempt 2 fails at 1500 -> starts waiting 3000ms.
        runCurrent()
        assertEquals(listOf(0L), attemptTimes)
        advanceTimeBy(1_500L)
        runCurrent()
        assertEquals(listOf(0L, 1_500L), attemptTimes)
        assertTrue(reconnecting.last())

        // Background at 2000ms (mid-backoff): pause cleanly, clear reconnecting, zero retries for 60s.
        advanceTimeBy(500L)
        active.value = false
        runCurrent()
        assertFalse(reconnecting.last())
        advanceTimeBy(60_000L)
        runCurrent()
        assertEquals(listOf(0L, 1_500L), attemptTimes)

        // Foreground at 62000ms: reconnects immediately at 0ms delay (backoff reset!).
        active.value = true
        runCurrent()
        assertEquals(listOf(0L, 1_500L, 62_000L), attemptTimes)
        assertFalse(closedOnBackground)

        // Background while connected cancels upstream stream immediately.
        active.value = false
        runCurrent()
        assertTrue(closedOnBackground)
        advanceTimeBy(30_000L)
        runCurrent()
        assertEquals(3, attempts)

        // Return to foreground again finishes cleanly via bangent_moved.
        active.value = true
        advanceUntilIdle()
        job.join()
        assertEquals(4, attempts)
        assertEquals(92_000L, attemptTimes.last())
    }
}
