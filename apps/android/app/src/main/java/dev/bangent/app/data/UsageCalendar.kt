package dev.bangent.app.data

import java.time.LocalDate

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
    fun costText(cost: Double): String = if (cost > 0) formatCost(cost) else "—"

    /** Share of the prompt served from cache, out of everything the model had to read. */
    fun cacheHitRate(tokens: TokenTotalsDto): Int? {
        val prompt = tokens.input + tokens.cacheRead + tokens.cacheWrite
        return if (prompt == 0L) null else Math.round(tokens.cacheRead * 100.0 / prompt).toInt()
    }
}
