package dev.bangent.app.ui.chat

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ArrivalsTest {
    @Test
    fun `history shown on open does not arrive`() {
        val arrivals = Arrivals()
        assertEquals(emptySet<String>(), arrivals.next(listOf("m0", "m1"), loaded = false))
        assertEquals(emptySet<String>(), arrivals.next(listOf("m0", "m1"), loaded = true))
    }

    @Test
    fun `rows appended at the tail arrive once`() {
        val arrivals = Arrivals()
        arrivals.next(listOf("m0"), loaded = true)
        assertEquals(setOf("m1", "trace-m2:0"), arrivals.next(listOf("m0", "m1", "trace-m2:0"), loaded = true))
        assertEquals(emptySet<String>(), arrivals.next(listOf("m0", "m1", "trace-m2:0"), loaded = true))
    }

    @Test
    fun `earlier history loaded above does not arrive`() {
        val arrivals = Arrivals()
        arrivals.next(listOf("m5", "m6"), loaded = true)
        assertEquals(emptySet<String>(), arrivals.next(listOf("m3", "m4", "m5", "m6"), loaded = true))
    }

    @Test
    fun `an empty chat's first message arrives`() {
        val arrivals = Arrivals()
        arrivals.next(emptyList(), loaded = true)
        assertEquals(setOf("m0"), arrivals.next(listOf("m0"), loaded = true))
    }

    @Test
    fun `rows keep arriving after the first load whatever the load state`() {
        val arrivals = Arrivals()
        arrivals.next(listOf("m0"), loaded = true)
        assertEquals(setOf("m1"), arrivals.next(listOf("m0", "m1"), loaded = false))
    }

    @Test
    fun `an arrival is taken once, so scrolling back does not replay it`() {
        val arrivals = Arrivals()
        arrivals.next(listOf("m0"), loaded = true)
        arrivals.next(listOf("m0", "m1"), loaded = true)
        assertTrue(arrivals.take("m1"))
        assertFalse(arrivals.take("m1"))
        arrivals.next(listOf("m0", "m1"), loaded = true)
        assertFalse(arrivals.take("m1"))
        assertFalse(arrivals.take("m0"))
    }

    @Test
    fun `an arrival not shown before the next update is dropped`() {
        val arrivals = Arrivals()
        arrivals.next(listOf("m0"), loaded = true)
        arrivals.next(listOf("m0", "m1"), loaded = true)
        arrivals.next(listOf("m0", "m1", "m2"), loaded = true)
        assertFalse(arrivals.take("m1"))
        assertTrue(arrivals.take("m2"))
    }
}
