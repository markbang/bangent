package dev.bangent.app.data

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject

internal enum class SavedProjection { Summary, Compact, Raw }

internal enum class HistoryProblem { NotReady, Changed, InvalidResponse, RequestFailed, Limit, InvalidQuery }

internal class HistoryReadException(val problem: HistoryProblem) : Exception()

internal class HistoryReadBudget(var remaining: Long = 8 * 1024 * 1024L) {
    fun consume(bytes: Long) {
        remaining -= bytes
        if (remaining < 0) throw HistoryReadException(HistoryProblem.Limit)
    }
}

@Serializable
internal data class SavedHistoryCursor(val before: String?)

@Serializable
internal data class SavedHistoryPage(val messages: List<JsonObject>, val before: String?)

@Serializable
internal data class SavedHistoryAfterPage(val messages: List<JsonObject>, val after: String?)

@Serializable
internal data class SavedTracePage(val assistants: List<TraceAssistantDto>, val next: Long?)

@Serializable
internal data class SavedSnapshotView(
    val host: HostDto,
    val messages: List<JsonObject>,
    val tools: Map<String, JsonObject> = emptyMap(),
)

@Serializable
internal data class SavedSnapshot(
    val session: SessionSummaryDto,
    val view: SavedSnapshotView,
    val cursor: String?,
    val history: SavedHistoryCursor,
    val traceEpoch: String? = null,
    val trust: TrustDto? = null,
) {
    fun anchor(sessionId: String): HistoryAnchor {
        if (trust != null || view.host.status != "running" || traceEpoch == null) historyError(HistoryProblem.NotReady)
        if (session.id != sessionId) historyError()
        val hostEpoch = parseHistoryCursor(cursor)?.epoch ?: historyError()
        return HistoryAnchor(sessionId, traceEpoch, hostEpoch)
    }
}

internal data class HistoryAnchor(val sessionId: String, val traceEpoch: String, val hostEpoch: String) {
    companion object {
        fun from(sessionId: String, snapshot: SnapshotDto): HistoryAnchor? {
            val traceEpoch = snapshot.traceEpoch ?: return null
            val cursor = parseHistoryCursor(snapshot.cursor) ?: return null
            if (snapshot.session.id != sessionId || snapshot.trust != null || snapshot.view.host.status != "running") return null
            return HistoryAnchor(sessionId, traceEpoch, cursor.epoch)
        }
    }
}

internal data class HistoryCursor(val epoch: String, val end: Long)

private val historyCursorPattern = Regex("^([A-Za-z0-9_-]{1,64}):(\\d{1,15})$")

internal fun parseHistoryCursor(cursor: String?): HistoryCursor? {
    val match = cursor?.let { historyCursorPattern.matchEntire(it) } ?: return null
    return HistoryCursor(match.groupValues[1], match.groupValues[2].toLong())
}

internal fun checkedHistoryEnd(before: String, epoch: String): Long =
    parseHistoryCursor(before)?.takeIf { it.epoch == epoch && it.end > 0 }?.end ?: historyError()

internal fun SavedHistoryPage.checkedBase(end: Long, epoch: String): Long {
    val base = end - messages.size
    if (messages.isEmpty() || base < 0 ||
        (if (base == 0L) before != null else parseHistoryCursor(before) != HistoryCursor(epoch, base))
    ) historyError()
    return base
}

internal fun historyError(problem: HistoryProblem = HistoryProblem.InvalidResponse): Nothing = throw HistoryReadException(problem)

internal fun AppFailure.historyProblem(): HistoryProblem = when {
    this is AppFailure.Http && status == 409 && code == "stale-cursor" -> HistoryProblem.Changed
    this is AppFailure.Http && (status == 503 && code == "pi-unavailable" || status == 409 && code == "trust-required") -> HistoryProblem.NotReady
    else -> HistoryProblem.RequestFailed
}

internal suspend fun ApiClient.readEarlierHistory(anchor: HistoryAnchor, before: String): SavedHistoryPage {
    val end = checkedHistoryEnd(before, anchor.traceEpoch)
    return savedHistoryPage(anchor.sessionId, before, anchor.traceEpoch, SavedProjection.Summary, HistoryReadBudget())
        .also { it.checkedBase(end, anchor.traceEpoch) }
}

/** The summary page that starts at `from`, checked to continue exactly where it says it does. */
internal suspend fun ApiClient.readLaterHistory(anchor: HistoryAnchor, from: Long): SavedHistoryAfterPage {
    if (from < 0) historyError()
    val page = savedHistoryAfter(anchor.sessionId, "${anchor.traceEpoch}:$from", anchor.traceEpoch, HistoryReadBudget())
    val end = from + page.messages.size
    if (page.messages.isEmpty() || (page.after != null && parseHistoryCursor(page.after) != HistoryCursor(anchor.traceEpoch, end))) historyError()
    return page
}
