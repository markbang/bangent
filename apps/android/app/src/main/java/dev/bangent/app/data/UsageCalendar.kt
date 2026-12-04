package dev.bangent.app.data

import kotlinx.serialization.json.JsonObject
import java.time.LocalDate
import java.time.format.DateTimeFormatter

/** Computed session usage diagnostics displayed inside the chat usage dialog. */
data class SessionUsageDiagnostics(
    val contextTokens: Long? = null,
    val contextWindow: Long? = null,
    val contextPercent: Double? = null,
    val speedTokPerSec: Double? = null,
    val cacheHitPercent: Int? = null,
    val tokens: TokenTotalsDto? = null,
    val cost: Double? = null,
) {
    val hasAnyData: Boolean
        get() = contextWindow != null || speedTokPerSec != null || tokens != null || (cost != null && cost > 0.0)
}

/** The 53-week, Sunday-first grid of the usage report, and the five steps its days are drawn in. */
object UsageCalendar {
    const val WEEK_COUNT = 53

    /** Week columns from [from] (a Sunday) to [to]; days after [to] are null. */
    fun weeksOf(from: String, to: String): List<List<String?>> {
        val start = LocalDate.parse(from)
        val end = LocalDate.parse(to)
        return List(WEEK_COUNT) { week ->
            List(7) { weekday ->
                val day = start.plusDays((week * 7 + weekday).toLong())
                if (day.isAfter(end)) null else day.toString()
            }
        }
    }

    /** Null-safe wrapper around [weeksOf] for UI rendering when server dates are blank or malformed. */
    fun safeWeeksOf(from: String, to: String): List<List<String?>> =
        runCatching { weeksOf(from, to) }.getOrDefault(emptyList())

    /** Formats an ISO-8601 local date safely, falling back cleanly on empty or malformed input. */
    fun formatDate(isoDate: String, formatter: DateTimeFormatter): String =
        if (isoDate.isBlank()) "—" else runCatching { LocalDate.parse(isoDate).format(formatter) }.getOrDefault(isoDate)

    /** Picks a valid initial date to highlight for [report] without assuming [UsageReportDto.to] is parseable. */
    fun initialSelectedDate(report: UsageReportDto, weeks: List<List<String?>>): String {
        if (report.to.isNotBlank() && runCatching { LocalDate.parse(report.to) }.isSuccess) {
            return report.to
        }
        val lastGridDate = weeks.asReversed().firstNotNullOfOrNull { week ->
            week.asReversed().firstOrNull { it != null }
        }
        if (lastGridDate != null) return lastGridDate
        return report.days.asReversed().firstOrNull { it.date.isNotBlank() }?.date.orEmpty()
    }

    /**
     * Maps a local pointer coordinate ([xPx], [yPx]) inside the heatmap grid to the date cell
     * under the finger. Clamps to the grid bounds and resolves trailing null slots in the newest
     * partial week to the nearest valid date so drag-to-scrub feels continuous.
     */
    fun dateAtOffset(
        weeks: List<List<String?>>,
        xPx: Float,
        yPx: Float,
        cellPx: Float,
        gapPx: Float,
    ): String? {
        if (weeks.isEmpty() || cellPx <= 0f || !xPx.isFinite() || !yPx.isFinite()) return null
        val stride = cellPx + gapPx.coerceAtLeast(0f)
        if (stride <= 0f) return null
        val weekIndex = (xPx / stride).toInt().coerceIn(0, weeks.lastIndex)
        val week = weeks[weekIndex]
        if (week.isEmpty()) return null
        val dayIndex = (yPx / stride).toInt().coerceIn(0, week.lastIndex)
        week[dayIndex]?.let { return it }
        for (d in dayIndex downTo 0) {
            week[d]?.let { return it }
        }
        for (w in weekIndex - 1 downTo 0) {
            weeks[w].getOrNull(dayIndex)?.let { return it }
        }
        return weeks.asReversed().firstNotNullOfOrNull { col -> col.asReversed().firstOrNull { it != null } }
    }

    /** Days with tokens in four steps by their quartile among the days with any; a day without tokens is 0. */
    fun levelsOf(days: List<UsageDayDto>): Map<String, Int> {
        val used = days.filter { it.tokens.total > 0 }
        val sorted = used.map { it.tokens.total }.sorted()
        fun step(tokens: Long): Int {
            val share = (sorted.lastIndexOf(tokens) + 1).toDouble() / sorted.size
            return when {
                share > 0.75 -> 4
                share > 0.5 -> 3
                share > 0.25 -> 2
                else -> 1
            }
        }
        return used.associate { it.date to step(it.tokens.total) }
    }

    /** A cost, or a dash when the provider reported none. */
    fun costText(cost: Double): String = if (cost.isFinite() && cost > 0.0) formatCost(cost) else "—"

    /** Share of the prompt served from cache, out of everything the model had to read. */
    fun cacheHitRate(tokens: TokenTotalsDto): Int? {
        val prompt = tokens.input + tokens.cacheRead + tokens.cacheWrite
        return if (prompt <= 0L) null else Math.round(tokens.cacheRead * 100.0 / prompt).toInt()
    }

    /** Parses the session stats `tokens` JSON object into structured [TokenTotalsDto]. */
    fun tokensFrom(raw: JsonObject?): TokenTotalsDto? {
        if (raw == null) return null
        val input = (raw.long("input") ?: 0L).coerceAtLeast(0L)
        val output = (raw.long("output") ?: 0L).coerceAtLeast(0L)
        val cacheRead = (raw.long("cacheRead") ?: 0L).coerceAtLeast(0L)
        val cacheWrite = (raw.long("cacheWrite") ?: 0L).coerceAtLeast(0L)
        val total = raw.long("total")?.coerceAtLeast(0L) ?: (input + output + cacheRead + cacheWrite)
        return TokenTotalsDto(
            input = input,
            output = output,
            cacheRead = cacheRead,
            cacheWrite = cacheWrite,
            total = total,
        )
    }

    /**
     * Output tokens per second of the newest finished turn, matching the web client's `outputSpeed`.
     * Returns null until a turn has finished with positive duration and output tokens.
     */
    fun outputSpeed(view: ViewDto): Double? {
        val turn = view.turns.lastOrNull() ?: return null
        if (turn.durationMs <= 0L) return null
        val before = if (view.turns.size >= 2) view.turns[view.turns.size - 2].timestamp else null
        var output = 0L
        for (message in view.messages) {
            if (message.role() != "assistant") continue
            val timestamp = message.long("timestamp") ?: continue
            if ((before == null || timestamp > before) && timestamp <= turn.timestamp) {
                output += (message.obj("usage")?.long("output") ?: 0L).coerceAtLeast(0L)
            }
        }
        return if (output <= 0L) null else (output * 1000.0) / turn.durationMs
    }

    /** Builds full diagnostics for the chat's session usage dialog. */
    fun sessionDiagnostics(stats: StatsDto?, view: ViewDto): SessionUsageDiagnostics {
        val usage = stats?.contextUsage
        val window = usage?.contextWindow?.takeIf { it > 0L }
        val contextTokens = usage?.tokens?.takeIf { it >= 0L }
        val percent = when {
            usage?.percent != null && usage.percent.isFinite() -> usage.percent.coerceIn(0.0, 100.0)
            contextTokens != null && window != null -> ((contextTokens.toDouble() / window) * 100.0).coerceIn(0.0, 100.0)
            else -> null
        }
        val tokens = tokensFrom(stats?.tokens)
        val cacheHit = tokens?.let { cacheHitRate(it) }
        val cost = stats?.cost?.takeIf { it.isFinite() && it >= 0.0 }
        return SessionUsageDiagnostics(
            contextTokens = contextTokens,
            contextWindow = window,
            contextPercent = percent,
            speedTokPerSec = outputSpeed(view),
            cacheHitPercent = cacheHit,
            tokens = tokens,
            cost = cost,
        )
    }
}
