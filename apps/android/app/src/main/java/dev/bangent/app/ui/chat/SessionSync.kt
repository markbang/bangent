package dev.bangent.app.ui.chat

import dev.bangent.app.data.AlwaysActive
import dev.bangent.app.data.AppFailure
import dev.bangent.app.data.AppPreferences
import dev.bangent.app.data.ReconnectBackoff
import dev.bangent.app.data.SseEvent
import dev.bangent.app.data.awaitActive
import dev.bangent.app.data.runWhileActive
import dev.bangent.app.data.string
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlin.random.Random

internal sealed interface ResetResult {
    data class Continue(val cursor: String?) : ResetResult
    data object Retry : ResetResult
    data object Stop : ResetResult
}

/**
 * Follows a session's SSE stream until cancelled, moved to another session, missing, or unauthorized.
 * Uses exponential backoff with jitter on reconnects, pauses cleanly while [active] is false, and
 * resets backoff immediately when returning to foreground or receiving healthy stream data.
 */
internal suspend fun followSessionEvents(
    initialCursor: String?,
    retryDelayMs: Long = ReconnectBackoff.DEFAULT_INITIAL_MS,
    maxRetryDelayMs: Long = ReconnectBackoff.DEFAULT_MAX_MS,
    jitterRatio: Double = ReconnectBackoff.DEFAULT_JITTER_RATIO,
    randomUnit: () -> Double = { Random.nextDouble(-1.0, 1.0) },
    backoff: ReconnectBackoff = ReconnectBackoff(retryDelayMs, maxRetryDelayMs, jitterRatio, randomUnit),
    active: StateFlow<Boolean> = AlwaysActive,
    onReconnecting: (Boolean) -> Unit = {},
    events: (cursor: String?) -> Flow<SseEvent>,
    onRecord: (JsonObject) -> Unit,
    onReset: suspend () -> ResetResult,
    onMoved: (String?) -> Unit,
    onUnauthorized: () -> Unit,
    onMissing: () -> Unit,
) {
    var current = initialCursor
    var pendingReset = false
    try {
        while (currentCoroutineContext().isActive) {
            if (!active.value) {
                onReconnecting(false)
                awaitActive(active)
                backoff.reset()
            }
            if (pendingReset) {
                when (val outcome = onReset()) {
                    is ResetResult.Continue -> {
                        current = outcome.cursor
                        pendingReset = false
                        backoff.reset()
                        onReconnecting(false)
                    }
                    ResetResult.Retry -> {
                        if (!active.value) continue
                        onReconnecting(true)
                        runWhileActive(active) { delay(backoff.nextDelayMs()) }
                        continue
                    }
                    ResetResult.Stop -> return
                }
            }
            var backedOff = false
            var paused = false
            try {
                paused = !runWhileActive(active) {
                    events(current).collect { event ->
                        backoff.reset()
                        onReconnecting(false)
                        if (event.id != null) current = event.id
                        if (event.data.isBlank()) return@collect
                        val record = runCatching {
                            AppPreferences.json.parseToJsonElement(event.data).jsonObject
                        }.getOrNull() ?: return@collect
                        when (record.string("type")) {
                            "bangent_reset" -> throw ResetSignal()
                            "bangent_moved" -> throw MovedSignal(record.string("sessionId")?.takeIf { it.isNotEmpty() })
                        }
                        onRecord(record)
                    }
                }
            } catch (_: ResetSignal) {
                pendingReset = true
                continue
            } catch (signal: MovedSignal) {
                onMoved(signal.sessionId)
                return
            } catch (failure: CancellationException) {
                throw failure
            } catch (failure: AppFailure) {
                when {
                    failure is AppFailure.Unauthorized -> {
                        onUnauthorized()
                        return
                    }
                    failure is AppFailure.Http && failure.status == 404 -> {
                        onMissing()
                        return
                    }
                    failure is AppFailure.Http && failure.status == 409 -> {
                        pendingReset = true
                        continue
                    }
                    else -> {
                        backedOff = true
                        if (!active.value) continue
                        onReconnecting(true)
                        runWhileActive(active) { delay(backoff.nextDelayMs()) }
                    }
                }
            }
            if (paused) continue
            if (!backedOff) {
                if (!active.value) continue
                onReconnecting(true)
                runWhileActive(active) { delay(backoff.nextDelayMs()) }
            }
        }
    } finally {
        onReconnecting(false)
    }
}

/**
 * Batches project file existence checks so paths queued while a request is in flight are always
 * drained in a follow-up batch instead of being dropped or stranded.
 */
internal class FileCheckQueue(
    private val scope: CoroutineScope,
    private val batchSize: Int = MAX_FILE_CHECKS,
    private val debounceMs: Long = 50L,
    private val check: suspend (List<String>) -> Set<String>,
    private val onResolved: (Map<String, Boolean>) -> Unit,
) {
    private val queued = LinkedHashSet<String>()
    private val inFlight = HashSet<String>()
    private var job: Job? = null
    private var running = false
    private var generation = 0

    fun enqueue(path: String, known: Map<String, Boolean>) {
        if (known.containsKey(path) || path in inFlight || !queued.add(path)) return
        schedule(debounceMs)
    }

    fun recheck(paths: Collection<String>) {
        if (paths.isEmpty()) return
        queued += paths
        schedule(0L)
    }

    fun clear() {
        generation++
        queued.clear()
        inFlight.clear()
        job?.cancel()
        job = null
        running = false
    }

    private fun schedule(delayMs: Long) {
        if (running) return
        running = true
        val myGen = generation
        job = scope.launch {
            try {
                if (delayMs > 0) delay(delayMs)
                drain(myGen)
            } finally {
                if (generation == myGen) {
                    running = false
                    inFlight.clear()
                }
            }
        }
    }

    private suspend fun drain(myGen: Int) {
        while (queued.isNotEmpty() && generation == myGen) {
            val batch = queued.take(batchSize)
            queued.removeAll(batch.toSet())
            inFlight.clear()
            inFlight += batch
            val found = try {
                check(batch)
            } catch (_: AppFailure) {
                continue
            } finally {
                if (generation == myGen) inFlight.clear()
            }
            if (generation != myGen) return
            onResolved(batch.associateWith { it in found })
        }
    }
}

/**
 * Debounces draft saves, preserves local edits against late or unavailable snapshots, retries
 * transient save failures with exponential backoff, surfaces repeated failures via
 * [onFailureStateChanged], and skips `PUT /draft` whenever unchanged or after account sign-out.
 */
internal class DraftSaver(
    private val scope: CoroutineScope,
    private val debounceMs: Long = 700L,
    private val retryInitialMs: Long = 1_500L,
    private val retryMaxMs: Long = 15_000L,
    private val maxAutoRetries: Int = 3,
    private val failureAlertThreshold: Int = 2,
    private val save: suspend (String) -> Unit,
    private val onFailureStateChanged: (Boolean) -> Unit = {},
) {
    private var touched = false
    private var revision = 0L
    private var lastSaved: String? = null
    private var activeSave: Any? = null
    private var job: Job? = null
    private var consecutiveFailures = 0
    private var failureReported = false

    fun snapshotToken(): Long = if (hasPendingSave()) -1L else revision

    fun isDirty(currentDraft: String): Boolean = shouldSave(currentDraft)

    // A cancelled in-flight write loses lastSaved; a retry waiting for backoff isn't a fresh debounce.
    val awaitingDebounce: Boolean
        get() = job?.isActive == true && activeSave == null && lastSaved != null && consecutiveFailures == 0

    fun applyServerSnapshot(token: Long, serverDraft: String, currentDraft: String): Boolean {
        if (token < 0L || revision != token || hasPendingSave() || isDirty(currentDraft)) return false
        syncFromServer(serverDraft)
        return true
    }

    fun syncFromServer(draft: String) {
        job?.cancel()
        job = null
        activeSave = null
        touched = false
        lastSaved = draft
        clearFailureState()
    }

    fun onChange(draft: String, immediate: Boolean = false) {
        val hadPending = hasPendingSave()
        cancelPending()
        if (!hadPending && draft == lastSaved) return
        revision++
        touched = true
        if (!shouldSave(draft)) {
            clearFailureState()
            return
        }
        job = scope.launch {
            if (!immediate && debounceMs > 0) delay(debounceMs)
            persistWithRetry(draft)
        }
    }

    fun cancelPending() {
        val wasInFlight = activeSave != null
        job?.cancel()
        job = null
        if (wasInFlight) {
            activeSave = null
            lastSaved = null
            touched = true
        }
    }

    fun flushOnClose(targetScope: CoroutineScope, draft: String, canFlush: () -> Boolean = { true }) {
        cancelPending()
        if (!canFlush() || !shouldSave(draft)) return
        targetScope.launch {
            if (!canFlush()) return@launch
            persist(draft)
        }
    }

    private fun hasPendingSave(): Boolean = job?.isActive == true || activeSave != null

    private fun shouldSave(draft: String): Boolean = (touched || lastSaved != null) && draft != lastSaved

    private fun clearFailureState() {
        consecutiveFailures = 0
        if (failureReported) {
            failureReported = false
            onFailureStateChanged(false)
        }
    }

    private fun recordFailure() {
        consecutiveFailures++
        if (!failureReported && consecutiveFailures >= failureAlertThreshold) {
            failureReported = true
            onFailureStateChanged(true)
        }
    }

    private suspend fun persistWithRetry(draft: String) {
        var retries = 0
        var pause = retryInitialMs.coerceAtLeast(1L)
        while (shouldSave(draft)) {
            when (persist(draft)) {
                PersistOutcome.Saved -> return
                PersistOutcome.PermanentFailure -> return
                PersistOutcome.TransientFailure -> {
                    if (retries >= maxAutoRetries) return
                    retries++
                    delay(pause)
                    pause = if (pause > retryMaxMs / 2L) retryMaxMs else (pause * 2L).coerceAtMost(retryMaxMs)
                }
            }
        }
    }

    private suspend fun persist(draft: String): PersistOutcome {
        if (!shouldSave(draft)) {
            clearFailureState()
            return PersistOutcome.Saved
        }
        val token = Any()
        activeSave = token
        return try {
            save(draft)
            if (activeSave === token) {
                lastSaved = draft
                revision++
                clearFailureState()
            }
            PersistOutcome.Saved
        } catch (failure: CancellationException) {
            throw failure
        } catch (failure: Throwable) {
            if (activeSave === token) {
                recordFailure()
            }
            if (isPermanentFailure(failure)) PersistOutcome.PermanentFailure else PersistOutcome.TransientFailure
        } finally {
            if (activeSave === token) activeSave = null
        }
    }

    private fun isPermanentFailure(failure: Throwable): Boolean = when (failure) {
        is AppFailure.Unauthorized -> true
        is AppFailure.Http -> failure.status in 400..499 && failure.status !in setOf(408, 429)
        else -> false
    }

    private enum class PersistOutcome { Saved, TransientFailure, PermanentFailure }
}

private class ResetSignal : Exception()

private class MovedSignal(val sessionId: String?) : Exception()

internal const val MAX_FILE_CHECKS = 200
