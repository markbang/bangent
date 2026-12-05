package dev.bangent.app.ui.chat

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import dev.bangent.app.data.ApiClient
import dev.bangent.app.data.HistoryAnchor
import dev.bangent.app.data.ReadingPosition
import dev.bangent.app.data.checkedHistoryEnd
import dev.bangent.app.data.readEarlierHistory
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.ensureActive
import kotlinx.serialization.json.JsonObject

class ReadingWindow internal constructor(val base: Long, val messages: List<JsonObject>, val before: String?) {
    val end: Long get() = base + messages.size
}

internal data class ReadingRestore(val position: ReadingPosition, val window: ReadingWindow? = null)

internal suspend fun ApiClient.readReadingWindow(anchor: HistoryAnchor, before: String, index: Long): ReadingWindow? {
    val boundary = checkedHistoryEnd(before, anchor.traceEpoch)
    if (index !in 0 until boundary) return null
    val contextEnd = minOf(boundary, index + 5)
    for (end in setOf(contextEnd, index + 1)) {
        val page = readEarlierHistory(anchor, "${anchor.traceEpoch}:$end")
        val base = end - page.messages.size
        if (index >= base) return ReadingWindow(base, page.messages, page.before)
    }
    return null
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
