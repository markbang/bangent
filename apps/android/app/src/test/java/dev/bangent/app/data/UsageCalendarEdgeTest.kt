package dev.bangent.app.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.format.DateTimeParseException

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
}
