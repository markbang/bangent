package dev.bangent.app.ui.chat

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import dev.bangent.app.data.ApiClient
import dev.bangent.app.data.HistoryAnchor
import dev.bangent.app.data.ReadingPosition
import dev.bangent.app.data.checkedHistoryEnd
import dev.bangent.app.data.readLaterHistory
import dev.bangent.app.data.role
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.ensureActive
import kotlinx.serialization.json.JsonObject

class ReadingWindow internal constructor(val base: Long, val messages: List<JsonObject>, val before: String?) {
    val end: Long get() = base + messages.size
}

internal data class ReadingRestore(val position: ReadingPosition, val window: ReadingWindow? = null)

/** A window starting just before a message, without the results that belong to a call before it. */
internal fun readingWindowFrom(anchor: HistoryAnchor, from: Long, messages: List<JsonObject>): ReadingWindow {
    val lead = messages.indexOfFirst { it.role() != "toolResult" }.takeIf { it >= 0 } ?: messages.size
    val base = from + lead
    return ReadingWindow(base, messages.drop(lead), if (base == 0L) null else "${anchor.traceEpoch}:$base")
}

/** One summary page read forward from just before the saved message, so the reader has the conversation below them. */
internal suspend fun ApiClient.readReadingWindow(anchor: HistoryAnchor, before: String, index: Long): ReadingWindow? {
    val boundary = checkedHistoryEnd(before, anchor.traceEpoch)
    if (index !in 0 until boundary) return null
    val from = maxOf(0L, index - 1)
    val window = readingWindowFrom(anchor, from, readLaterHistory(anchor, from).messages)
    return window.takeIf { index in it.base until it.end }
}

internal class ReadingVisit {
    var resolved by mutableStateOf(false)
        private set
    var restore by mutableStateOf<ReadingRestore?>(null)
        private set
    var keepViewport by mutableStateOf(false)
        private set
    private var query: Job? = null

    suspend fun resolve(lookup: suspend () -> ReadingRestore?) = coroutineScope {
        if (resolved) return@coroutineScope
        val job = coroutineContext[Job]
        query = job
        try {
            val result = lookup()
            ensureActive()
            restore = result
            resolved = true
        } finally {
            if (query === job) query = null
        }
    }

    fun pause() { query?.cancel() }

    fun interrupt(keepViewport: Boolean = false) {
        query?.cancel()
        restore = null
        resolved = true
        this.keepViewport = keepViewport
    }
}
