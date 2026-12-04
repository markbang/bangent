package dev.bangent.app.data

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.format.DateTimeFormatter
import java.time.format.DateTimeParseException
import java.util.Locale

class UsageCalendarEdgeTest {
    @Test
    fun `empty report and zero-token days produce empty levels, dash cost, and null cache hit rate`() {
        assertEquals(emptyMap<String, Int>(), UsageCalendar.levelsOf(emptyList()))
        assertEquals(
            emptyMap<String, Int>(),
            UsageCalendar.levelsOf(
                listOf(
                    UsageDayDto(date = "2026-01-01", tokens = TokenTotalsDto(total = 0)),
                    UsageDayDto(date = "2026-01-02", tokens = TokenTotalsDto(total = 0)),
                ),
            ),
        )

        // Single active day and tied totals stay bounded in 1..4 without dividing by zero.
        assertEquals(
            mapOf("2026-01-03" to 4),
            UsageCalendar.levelsOf(listOf(UsageDayDto("2026-01-03", TokenTotalsDto(total = 1)))),
        )
        assertEquals(
            mapOf("2026-01-03" to 4, "2026-01-04" to 4),
            UsageCalendar.levelsOf(
                listOf(
                    UsageDayDto("2026-01-03", TokenTotalsDto(total = 500)),
                    UsageDayDto("2026-01-04", TokenTotalsDto(total = 500)),
                ),
            ),
        )

        assertEquals("—", UsageCalendar.costText(0.0))
        assertEquals("—", UsageCalendar.costText(-0.01))
        assertEquals("$0.0042", UsageCalendar.costText(0.0042))
        assertEquals("$1.25", UsageCalendar.costText(1.25))

        assertNull(UsageCalendar.cacheHitRate(TokenTotalsDto()))
        assertEquals(0, UsageCalendar.cacheHitRate(TokenTotalsDto(input = 1000, cacheRead = 0, cacheWrite = 0)))
        assertEquals(100, UsageCalendar.cacheHitRate(TokenTotalsDto(input = 0, cacheRead = 1000, cacheWrite = 0)))
        assertEquals(67, UsageCalendar.cacheHitRate(TokenTotalsDto(input = 100, cacheRead = 200, cacheWrite = 0)))
    }

    @Test
    fun `weeksOf handles leap year February 29 and non-leap year boundary accurately`() {
        val leapSpan = UsageCalendar.weeksOf(from = "2024-02-25", to = "2025-02-28")
        assertEquals(UsageCalendar.WEEK_COUNT, leapSpan.size)
        assertTrue(leapSpan.all { it.size == 7 })
        // 2024-02-25 (Sun) -> 2024-02-29 (Thu) is index 4 in week 0.
        assertEquals("2024-02-29", leapSpan[0][4])
        assertEquals("2024-03-01", leapSpan[0][5])

        val flatLeap = leapSpan.flatten().filterNotNull()
        assertEquals("2024-02-25", flatLeap.first())
        assertEquals("2025-02-28", flatLeap.last())
        assertTrue("2024-02-29" in flatLeap)
        assertFalse("2025-02-29" in flatLeap)
        assertEquals(370, flatLeap.size)
        assertNull(leapSpan[52][6])

        val nonLeap = UsageCalendar.weeksOf(from = "2025-02-23", to = "2025-03-01")
        assertEquals("2025-02-28", nonLeap[0][5])
        assertEquals("2025-03-01", nonLeap[0][6])
        assertFalse("2025-02-29" in nonLeap.flatten())
    }

    @Test
    fun `weeksOf handles single-day and inverted ranges cleanly`() {
        val single = UsageCalendar.weeksOf(from = "2026-06-07", to = "2026-06-07")
        assertEquals(listOf("2026-06-07"), single.flatten().filterNotNull())
        assertEquals("2026-06-07", single[0][0])
        assertNull(single[0][1])

        val inverted = UsageCalendar.weeksOf(from = "2026-06-10", to = "2026-06-01")
        assertEquals(UsageCalendar.WEEK_COUNT, inverted.size)
        assertTrue(inverted.flatten().all { it == null })
    }

    @Test
    fun `weeksOf rejects empty, malformed, and impossible calendar dates`() {
        val invalidPairs = listOf(
            "" to "2026-01-01",
            "2026-01-01" to "",
            "not-a-date" to "2026-01-01",
            "2026-01-01" to "2026/01/02",
            "2026-13-01" to "2026-12-31",
            "2025-02-29" to "2025-03-01",
        )
        for ((from, to) in invalidPairs) {
            var threw = false
            try {
                UsageCalendar.weeksOf(from, to)
            } catch (_: DateTimeParseException) {
                threw = true
            }
            assertTrue("Expected DateTimeParseException for ($from, $to)", threw)
        }
    }

    @Test
    fun `safeWeeksOf, formatDate, and initialSelectedDate recover gracefully on empty or invalid dates`() {
        assertEquals(emptyList<List<String?>>(), UsageCalendar.safeWeeksOf("", "2026-01-01"))
        assertEquals(emptyList<List<String?>>(), UsageCalendar.safeWeeksOf("2026-01-01", "not-a-date"))
        assertEquals(emptyList<List<String?>>(), UsageCalendar.safeWeeksOf("2025-02-29", "2025-03-01"))

        val fmt = DateTimeFormatter.ofPattern("yyyy/MM/dd", Locale.US)
        assertEquals("2026/12/04", UsageCalendar.formatDate("2026-12-04", fmt))
        assertEquals("—", UsageCalendar.formatDate("", fmt))
        assertEquals("—", UsageCalendar.formatDate("   ", fmt))
        assertEquals("not-a-date", UsageCalendar.formatDate("not-a-date", fmt))
        assertEquals("2025-02-29", UsageCalendar.formatDate("2025-02-29", fmt))

        val validWeeks = UsageCalendar.safeWeeksOf("2025-11-30", "2026-12-04")
        assertEquals(UsageCalendar.WEEK_COUNT, validWeeks.size)
        val validReport = UsageReportDto(from = "2025-11-30", to = "2026-12-04")
        assertEquals("2026-12-04", UsageCalendar.initialSelectedDate(validReport, validWeeks))

        // Invalid `to` falls back to last non-null grid date, or last day entry when grid is empty.
        val badToReport = UsageReportDto(from = "2025-11-30", to = "bad-date")
        assertEquals("2026-12-04", UsageCalendar.initialSelectedDate(badToReport, validWeeks))

        val emptyGridReport = UsageReportDto(
            from = "",
            to = "",
            days = listOf(UsageDayDto(date = "2026-11-20", tokens = TokenTotalsDto(total = 100))),
        )
        assertEquals("2026-11-20", UsageCalendar.initialSelectedDate(emptyGridReport, emptyList()))
        assertEquals("", UsageCalendar.initialSelectedDate(UsageReportDto(), emptyList()))
    }

    @Test
    fun `dateAtOffset maps grid coordinates, gaps, bounds clamping, and trailing nulls accurately`() {
        val weeks = UsageCalendar.weeksOf(from = "2025-11-30", to = "2026-12-04")
        val cell = 14f
        val gap = 3f
        val stride = cell + gap

        // Week 0, Sunday -> 2025-11-30; Week 0, Tuesday -> 2025-12-02.
        assertEquals("2025-11-30", UsageCalendar.dateAtOffset(weeks, 5f, 5f, cell, gap))
        assertEquals("2025-12-02", UsageCalendar.dateAtOffset(weeks, 5f, stride * 2 + 4f, cell, gap))

        // Pointer resting in the 3px gap resolves cleanly without returning null.
        assertEquals("2025-12-07", UsageCalendar.dateAtOffset(weeks, stride + cell + 1f, 2f, cell, gap))

        // Negative / out-of-bounds offsets clamp cleanly to edges.
        assertEquals("2025-11-30", UsageCalendar.dateAtOffset(weeks, -50f, -20f, cell, gap))

        // Week 52 ends on Friday 2026-12-04 (weekday index 5); Saturday (index 6) is null -> clamps to Friday.
        assertNull(weeks[52][6])
        assertEquals("2026-12-04", UsageCalendar.dateAtOffset(weeks, stride * 52 + 7f, stride * 6 + 7f, cell, gap))
        assertEquals("2026-12-04", UsageCalendar.dateAtOffset(weeks, stride * 80f, stride * 20f, cell, gap))

        // Degenerate inputs return null cleanly.
        assertNull(UsageCalendar.dateAtOffset(emptyList(), 5f, 5f, cell, gap))
        assertNull(UsageCalendar.dateAtOffset(weeks, 5f, 5f, 0f, gap))
        assertNull(UsageCalendar.dateAtOffset(weeks, Float.NaN, 5f, cell, gap))
    }

    @Test
    fun `tokensFrom, outputSpeed, and sessionDiagnostics compute complete usage metrics safely`() {
        val tokensJson = JsonObject(
            mapOf(
                "input" to JsonPrimitive(200),
                "output" to JsonPrimitive(160),
                "cacheRead" to JsonPrimitive(800),
                "cacheWrite" to JsonPrimitive(0),
                "total" to JsonPrimitive(1160),
            ),
        )
        val parsed = UsageCalendar.tokensFrom(tokensJson)
        assertNotNull(parsed)
        assertEquals(TokenTotalsDto(input = 200, output = 160, cacheRead = 800, cacheWrite = 0, total = 1160), parsed)
        assertNull(UsageCalendar.tokensFrom(null))

        val view = ViewDto(
            turns = listOf(
                TurnDto(timestamp = 1_000L, durationMs = 1_000L),
                TurnDto(timestamp = 4_000L, durationMs = 2_000L),
            ),
            messages = listOf(
                JsonObject(
                    mapOf(
                        "role" to JsonPrimitive("assistant"),
                        "timestamp" to JsonPrimitive(900L),
                        "usage" to JsonObject(mapOf("output" to JsonPrimitive(500))),
                    ),
                ),
                JsonObject(
                    mapOf(
                        "role" to JsonPrimitive("assistant"),
                        "timestamp" to JsonPrimitive(2_500L),
                        "usage" to JsonObject(mapOf("output" to JsonPrimitive(100))),
                    ),
                ),
                JsonObject(
                    mapOf(
                        "role" to JsonPrimitive("assistant"),
                        "timestamp" to JsonPrimitive(4_000L),
                        "usage" to JsonObject(mapOf("output" to JsonPrimitive(60))),
                    ),
                ),
            ),
        )
        // Newest turn spans (1_000, 4_000] with 100 + 60 = 160 output tokens over 2000ms -> 80 tok/s.
        assertEquals(80.0, UsageCalendar.outputSpeed(view)!!, 0.001)

        // Zero duration or no turns yields null speed.
        assertNull(UsageCalendar.outputSpeed(ViewDto()))
        assertNull(UsageCalendar.outputSpeed(view.copy(turns = listOf(TurnDto(timestamp = 4_000L, durationMs = 0L)))))

        val stats = StatsDto(
            tokens = tokensJson,
            cost = 0.045,
            contextUsage = ContextUsageDto(tokens = 25_000, contextWindow = 100_000, percent = null),
        )
        val diagnostics = UsageCalendar.sessionDiagnostics(stats, view)
        assertTrue(diagnostics.hasAnyData)
        assertEquals(25_000L, diagnostics.contextTokens)
        assertEquals(100_000L, diagnostics.contextWindow)
        assertEquals(25.0, diagnostics.contextPercent!!, 0.001)
        assertEquals(80.0, diagnostics.speedTokPerSec!!, 0.001)
        assertEquals(80, diagnostics.cacheHitPercent)
        assertEquals(0.045, diagnostics.cost!!, 0.0001)

        val empty = UsageCalendar.sessionDiagnostics(null, ViewDto())
        assertFalse(empty.hasAnyData)
        assertNull(empty.speedTokPerSec)
        assertNull(empty.cacheHitPercent)
        assertNull(empty.contextPercent)
    }
}
