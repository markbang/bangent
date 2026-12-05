package dev.bangent.app.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ReadingPositionsTest {
    @Test
    fun metadataIsBoundedAndScopedToConfirmedConnectionSessionAndRevision() {
        var disk: String? = null
        val store = ReadingPositions({ disk }, { disk = it })
        val position = ReadingPosition("m42:1", -31)
        val origin = "https://a.example.test"
        val owner = "owner@example.test"
        val scope = ReadingPositions.scope(origin, owner, "thread")
        store.save(scope, testAnchor, position)
        assertEquals(position, ReadingPositions({ disk }, {}).load(scope, testAnchor))
        assertFalse(disk.orEmpty().contains(owner))
        assertFalse(disk.orEmpty().contains(origin))
        assertNull(store.load(ReadingPositions.scope(origin, "other@example.test", "thread"), testAnchor))
        assertNull(store.load(ReadingPositions.scope("https://a.example.test:8443", owner, "thread"), testAnchor))
        assertNull(store.load(ReadingPositions.scope("http://a.example.test", owner, "thread"), testAnchor))
        assertNull(store.load(ReadingPositions.scope(origin, owner, "other-thread"), testAnchor))
        assertNull(store.load(scope, testAnchor.copy(traceEpoch = "replaced")))
        assertNull(store.load(scope, testAnchor.copy(hostEpoch = "restarted")))

        for (i in 0..32) store.save(ReadingPositions.scope(origin, owner, "thread-$i"), testAnchor, position)
        assertTrue(disk.orEmpty().length < 7_000)
        assertNull(store.load(scope, testAnchor))
        assertNull(store.load(ReadingPositions.scope(origin, owner, "thread-0"), testAnchor))
        val last = ReadingPositions.scope(origin, owner, "thread-32")
        assertEquals(position, store.load(last, testAnchor))
        store.save(last, testAnchor, null)
        assertNull(store.load(last, testAnchor))
    }

    @Test
    fun corruptOrDeniedStorageAndInvalidPositionsDoNotBreakReading() {
        val scope = ReadingPositions.scope("https://example.test", "owner@example.test", "thread")
        val position = ReadingPosition("m8", 12)
        var disk: String? = "broken"
        val store = ReadingPositions({ disk }, { disk = it })
        assertNull(store.load(scope, testAnchor))
        store.save(scope, testAnchor, ReadingPosition("not-saved", 0))
        assertEquals("broken", disk)
        store.save(scope, testAnchor, ReadingPosition("m8", Int.MIN_VALUE))
        assertEquals("broken", disk)
        store.save(scope, testAnchor, position)
        assertEquals(position, store.load(scope, testAnchor))
        val denied = ReadingPositions({ throw SecurityException() }, { error("could not write") })
        assertNull(denied.load(scope, testAnchor))
        denied.save(scope, testAnchor, position)
        ReadingPositions({ null }, { throw SecurityException() }).save(scope, testAnchor, position)
    }
}
