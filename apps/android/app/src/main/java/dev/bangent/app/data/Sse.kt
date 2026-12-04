package dev.bangent.app.data

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlin.random.Random

data class SseEvent(val id: String?, val data: String)

internal val AlwaysActive: StateFlow<Boolean> = MutableStateFlow(true)

/**
 * Exponential backoff with bounded jitter for SSE reconnect loops:
 * 1.5s -> 3s -> 6s -> 12s -> 15s cap by default. Calling [reset] after a healthy stream restores
 * the initial delay.
 */
internal class ReconnectBackoff(
    private val initialMs: Long = DEFAULT_INITIAL_MS,
    private val maxMs: Long = DEFAULT_MAX_MS,
    private val jitterRatio: Double = DEFAULT_JITTER_RATIO,
    private val randomUnit: () -> Double = { Random.nextDouble(-1.0, 1.0) },
) {
    private var attempt = 0

    fun nextDelayMs(): Long {
        val base = baseDelayMs(attempt)
        attempt++
        if (jitterRatio <= 0.0 || base <= 0L) return base
        val unit = randomUnit().coerceIn(-1.0, 1.0)
        val jittered = (base * (1.0 + unit * jitterRatio)).toLong()
        return jittered.coerceIn(1L, maxMs.coerceAtLeast(1L))
    }

    fun reset() {
        attempt = 0
    }

    private fun baseDelayMs(step: Int): Long {
        if (initialMs <= 0L || maxMs <= 0L) return 0L
        var current = initialMs.coerceAtMost(maxMs)
        repeat(step) {
            if (current >= maxMs) return maxMs
            current = if (current > maxMs / 2L) maxMs else (current * 2L).coerceAtMost(maxMs)
        }
        return current
    }

    companion object {
        const val DEFAULT_INITIAL_MS = 1_500L
        const val DEFAULT_MAX_MS = 15_000L
        const val DEFAULT_JITTER_RATIO = 0.2
    }
}

/** Suspends until [active] is true. */
internal suspend fun awaitActive(active: StateFlow<Boolean>) {
    if (!active.value) active.first { it }
}

/**
 * Runs [block] while [active] stays true, cancelling [block] immediately if [active] flips false.
 * Returns true if [block] completed while active, or false if it was paused by [active] becoming
 * false. Any non-cancellation failure thrown by [block] is rethrown unless cancelled by pause.
 */
internal suspend fun runWhileActive(
    active: StateFlow<Boolean>,
    block: suspend () -> Unit,
): Boolean {
    if (!active.value) return false
    var paused = false
    var failure: Throwable? = null
    coroutineScope {
        val work = launch {
            try {
                block()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Throwable) {
                failure = error
            }
        }
        val watcher = launch {
            active.first { !it }
            paused = true
            work.cancel()
        }
        work.join()
        watcher.cancel()
    }
    failure?.let { throw it }
    if (paused && !active.value) return false
    return true
}

/** Incremental `text/event-stream` parser: feed lines, receive a whole event on every blank line. */
class SseParser {
    private val data = StringBuilder()
    private var hasData = false
    private var lastEventId: String? = null

    fun feed(line: String): SseEvent? {
        val clean = line.removeSuffix("\r")
        if (clean.isEmpty()) return dispatch()
        if (clean.startsWith(":")) return null
        val colon = clean.indexOf(':')
        val field = if (colon == -1) clean else clean.substring(0, colon)
        var value = if (colon == -1) "" else clean.substring(colon + 1)
        if (value.startsWith(" ")) value = value.substring(1)
        when (field) {
            "data" -> {
                if (hasData) data.append('\n')
                data.append(value)
                hasData = true
            }
            "id" -> if (!value.contains('\u0000')) lastEventId = value
        }
        return null
    }

    private fun dispatch(): SseEvent? {
        if (!hasData) return null
        val event = SseEvent(lastEventId, data.toString())
        data.clear()
        hasData = false
        return event
    }
}
