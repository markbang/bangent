package dev.bangent.app.ui.chat

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ThreadScrollTest {
    private val thresholdPx = 96

    @Test
    fun `tall last message scrolled above threshold is not near bottom`() {
        val tallScrolledUp = ViewportMetrics(
            totalItemsCount = 2,
            firstVisibleIndex = 1,
            firstVisibleOffset = 1200,
            lastVisibleIndex = 1,
            distanceToBottomPx = 420,
            canScrollForward = true,
            canScrollBackward = true,
            isScrollInProgress = false,
        )
        assertFalse(isNearBottom(tallScrolledUp, thresholdPx))

        val tallNearEnd = tallScrolledUp.copy(distanceToBottomPx = 48)
        assertTrue(isNearBottom(tallNearEnd, thresholdPx))
    }

    @Test
    fun `upward user drag unlocks pin immediately while short non-scrollable list stays pinned`() {
        val pinned = ThreadScrollState(pinnedToBottom = true, hasPositionedInitial = true)

        assertFalse(onUserScrollDelta(pinned, deltaY = 12f, canScrollBackward = true).pinnedToBottom)
        assertTrue(onUserScrollDelta(pinned, deltaY = -12f, canScrollBackward = true).pinnedToBottom)
        assertTrue(onUserScrollDelta(pinned, deltaY = 12f, canScrollBackward = false).pinnedToBottom)

        val sentWithIme = onPromptSubmitted(pinned, imeOpen = true)
        val readerTookOver = onUserScrollDelta(sentWithIme, deltaY = 12f, canScrollBackward = true)
        assertFalse(shouldAutoFollow(readerTookOver, isScrollInProgress = false))
        assertFalse(readerTookOver.followUntilImeClosed)
    }

    @Test
    fun `streaming growth keeps bottom pin when reader has not scrolled up`() {
        val initial = ThreadScrollState(pinnedToBottom = true, hasPositionedInitial = true)
        val atBottom = ViewportMetrics(
            totalItemsCount = 10,
            firstVisibleIndex = 7,
            firstVisibleOffset = 200,
            lastVisibleIndex = 9,
            distanceToBottomPx = 0,
            canScrollForward = false,
            canScrollBackward = true,
            isScrollInProgress = false,
        )
        val grewWhileStreaming = atBottom.copy(
            distanceToBottomPx = 180,
            canScrollForward = true,
        )

        val next = onViewportChanged(
            state = initial,
            previous = atBottom,
            current = grewWhileStreaming,
            thresholdPx = thresholdPx,
            jumpingToBottom = false,
        )
        assertTrue(next.pinnedToBottom)
        assertTrue(shouldAutoFollow(next, isScrollInProgress = false))
        assertFalse(shouldShowScrollToBottom(next, grewWhileStreaming, thresholdPx))
    }

    @Test
    fun `a page read ahead above the reader keeps the bottom pin while a reply grows`() {
        val initial = ThreadScrollState(pinnedToBottom = true, hasPositionedInitial = true)
        val atBottom = ViewportMetrics(
            totalItemsCount = 10,
            firstVisibleIndex = 7,
            firstVisibleOffset = 200,
            lastVisibleIndex = 9,
            distanceToBottomPx = 0,
            canScrollForward = false,
            canScrollBackward = true,
            isScrollInProgress = false,
            firstVisibleKey = "m7",
        )
        val prependedAndGrew = atBottom.copy(
            totalItemsCount = 26,
            firstVisibleIndex = 23,
            lastVisibleIndex = 25,
            distanceToBottomPx = 180,
            canScrollForward = true,
        )

        val next = onViewportChanged(initial, atBottom, prependedAndGrew, thresholdPx, jumpingToBottom = false)
        assertTrue(next.pinnedToBottom)

        val scrolledToAnotherRow = prependedAndGrew.copy(firstVisibleKey = "m6", firstVisibleOffset = 40)
        assertFalse(onViewportChanged(initial, prependedAndGrew, scrolledToAnotherRow, thresholdPx, jumpingToBottom = false).pinnedToBottom)
    }

    @Test
    fun `scrolling upward locks reading position and shows pill until returning to bottom`() {
        val initial = ThreadScrollState(pinnedToBottom = true, hasPositionedInitial = true)
        val atBottom = ViewportMetrics(
            totalItemsCount = 15,
            firstVisibleIndex = 11,
            firstVisibleOffset = 100,
            lastVisibleIndex = 14,
            distanceToBottomPx = 0,
            canScrollForward = false,
            canScrollBackward = true,
            isScrollInProgress = false,
        )
        val scrolledUp = ViewportMetrics(
            totalItemsCount = 15,
            firstVisibleIndex = 2,
            firstVisibleOffset = 0,
            lastVisibleIndex = 6,
            distanceToBottomPx = 900,
            canScrollForward = true,
            canScrollBackward = true,
            isScrollInProgress = false,
        )

        val locked = onViewportChanged(
            state = initial,
            previous = atBottom,
            current = scrolledUp,
            thresholdPx = thresholdPx,
            jumpingToBottom = false,
        )
        assertFalse(locked.pinnedToBottom)
        assertFalse(shouldAutoFollow(locked, isScrollInProgress = false))
        assertTrue(shouldShowScrollToBottom(locked, scrolledUp, thresholdPx))

        // New streaming content arrives while reader is locked on history: must stay locked.
        val afterStreamingToken = scrolledUp.copy(totalItemsCount = 16, distanceToBottomPx = 1100)
        val stillLocked = onViewportChanged(
            state = locked,
            previous = scrolledUp,
            current = afterStreamingToken,
            thresholdPx = thresholdPx,
            jumpingToBottom = false,
        )
        assertFalse(stillLocked.pinnedToBottom)
        assertFalse(shouldAutoFollow(stillLocked, isScrollInProgress = false))
        assertTrue(shouldShowScrollToBottom(stillLocked, afterStreamingToken, thresholdPx))

        // Returning to the bottom re-pins and hides the pill.
        val backAtBottom = atBottom.copy(totalItemsCount = 16, lastVisibleIndex = 15)
        val repinned = onViewportChanged(
            state = stillLocked,
            previous = afterStreamingToken,
            current = backAtBottom,
            thresholdPx = thresholdPx,
            jumpingToBottom = false,
        )
        assertTrue(repinned.pinnedToBottom)
        assertFalse(shouldShowScrollToBottom(repinned, backAtBottom, thresholdPx))
    }

    @Test
    fun `programmatic jump to bottom does not unpin on intermediate frames`() {
        val state = ThreadScrollState(pinnedToBottom = true, hasPositionedInitial = true)
        val prev = ViewportMetrics(20, 12, 0, 16, 400, true, true, true)
        val midJump = ViewportMetrics(20, 8, 0, 12, 800, true, true, true)

        val next = onViewportChanged(
            state = state,
            previous = prev,
            current = midJump,
            thresholdPx = thresholdPx,
            jumpingToBottom = true,
        )
        assertTrue(next.pinnedToBottom)
    }

    @Test
    fun `upward drag inside bottom threshold stays unpinned until gesture settles`() {
        val unlocked = ThreadScrollState(pinnedToBottom = false, hasPositionedInitial = true)
        val atBottom = ViewportMetrics(10, 7, 200, 9, 0, false, true, false)
        val draggingUpSlightly = atBottom.copy(
            firstVisibleOffset = 180,
            distanceToBottomPx = 20,
            canScrollForward = true,
            isScrollInProgress = true,
        )

        val stillUnlocked = onViewportChanged(
            state = unlocked,
            previous = atBottom,
            current = draggingUpSlightly,
            thresholdPx = thresholdPx,
            jumpingToBottom = false,
        )
        assertFalse(stillUnlocked.pinnedToBottom)

        val settledNearBottom = draggingUpSlightly.copy(isScrollInProgress = false)
        val repinned = onViewportChanged(
            state = stillUnlocked,
            previous = draggingUpSlightly,
            current = settledNearBottom,
            thresholdPx = thresholdPx,
            jumpingToBottom = false,
        )
        assertTrue(repinned.pinnedToBottom)
    }

    @Test
    fun `programmatic scroll away from bottom unpins even without prior bottom snapshot`() {
        val initial = ThreadScrollState(pinnedToBottom = true, hasPositionedInitial = true)
        val atTop = ViewportMetrics(
            totalItemsCount = 19,
            firstVisibleIndex = 0,
            firstVisibleOffset = 0,
            lastVisibleIndex = 4,
            distanceToBottomPx = 1200,
            canScrollForward = true,
            canScrollBackward = false,
            isScrollInProgress = false,
        )

        val unpinnedFromNull = onViewportChanged(
            state = initial,
            previous = null,
            current = atTop,
            thresholdPx = thresholdPx,
            jumpingToBottom = false,
        )
        assertFalse(unpinnedFromNull.pinnedToBottom)
        assertTrue(shouldShowScrollToBottom(unpinnedFromNull, atTop, thresholdPx))

        val unpinnedFromStaleTop = onViewportChanged(
            state = initial,
            previous = atTop,
            current = atTop,
            thresholdPx = thresholdPx,
            jumpingToBottom = false,
        )
        assertFalse(unpinnedFromStaleTop.pinnedToBottom)
        assertTrue(shouldShowScrollToBottom(unpinnedFromStaleTop, atTop, thresholdPx))
    }

    @Test
    fun `viewport updates before initial positioning never unpin or show pill`() {
        val unpositioned = ThreadScrollState(pinnedToBottom = true, hasPositionedInitial = false)
        val atTop = ViewportMetrics(
            totalItemsCount = 19,
            firstVisibleIndex = 0,
            firstVisibleOffset = 0,
            lastVisibleIndex = 4,
            distanceToBottomPx = 1200,
            canScrollForward = true,
            canScrollBackward = false,
            isScrollInProgress = false,
        )

        val next = onViewportChanged(
            state = unpositioned,
            previous = null,
            current = atTop,
            thresholdPx = thresholdPx,
            jumpingToBottom = false,
        )
        assertTrue(next.pinnedToBottom)
        assertFalse(shouldShowScrollToBottom(next, atTop, thresholdPx))
    }

    @Test
    fun `jumpPreScrollIndex pre-positions only across long distances`() {
        assertNull(jumpPreScrollIndex(firstVisibleIndex = 10, targetIndex = 20, maxSmoothSpan = 12))
        assertEquals(28, jumpPreScrollIndex(firstVisibleIndex = 2, targetIndex = 40, maxSmoothSpan = 12))
    }

    @Test
    fun `submitting a prompt re-pins scroll state while unsolicited updates stay locked`() {
        val scrolledUp = ViewportMetrics(
            totalItemsCount = 15,
            firstVisibleIndex = 2,
            firstVisibleOffset = 0,
            lastVisibleIndex = 6,
            distanceToBottomPx = 900,
            canScrollForward = true,
            canScrollBackward = true,
            isScrollInProgress = false,
        )
        val locked = ThreadScrollState(pinnedToBottom = false, hasPositionedInitial = true)

        // Without submitting, incoming messages never steal scroll lock.
        val afterPassiveGrowth = onViewportChanged(
            state = locked,
            previous = scrolledUp,
            current = scrolledUp.copy(totalItemsCount = 16, distanceToBottomPx = 1100),
            thresholdPx = thresholdPx,
            jumpingToBottom = false,
        )
        assertFalse(afterPassiveGrowth.pinnedToBottom)
        assertFalse(shouldAutoFollow(afterPassiveGrowth, isScrollInProgress = false))

        // Submitting a new prompt re-pins to bottom immediately.
        val repinned = onPromptSubmitted(afterPassiveGrowth)
        assertTrue(repinned.pinnedToBottom)
        assertTrue(repinned.hasPositionedInitial)
        assertTrue(shouldAutoFollow(repinned, isScrollInProgress = false))
    }
}
