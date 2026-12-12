package dev.bangent.app.ui.chat

/**
 * Snapshot of the chat list viewport used to decide whether streaming replies may follow
 * the bottom edge or must stay strictly locked to the reader's chosen scroll position.
 */
data class ViewportMetrics(
    val totalItemsCount: Int,
    val firstVisibleIndex: Int,
    val firstVisibleOffset: Int,
    val lastVisibleIndex: Int?,
    val distanceToBottomPx: Int,
    val canScrollForward: Boolean,
    val canScrollBackward: Boolean,
    val isScrollInProgress: Boolean,
    /** The first visible row's key: a page read in above it moves its index, not the row. */
    val firstVisibleKey: Any? = null,
)

data class ThreadScrollState(
    val pinnedToBottom: Boolean = true,
    val hasPositionedInitial: Boolean = false,
    val followUntilImeClosed: Boolean = false,
)

/** True when the viewport is already at or within [thresholdPx] of the trailing edge. */
fun isNearBottom(metrics: ViewportMetrics, thresholdPx: Int): Boolean {
    if (metrics.totalItemsCount <= 0) return true
    if (!metrics.canScrollForward) return true
    val lastIndex = metrics.lastVisibleIndex ?: return true
    return lastIndex >= metrics.totalItemsCount - 1 && metrics.distanceToBottomPx <= thresholdPx
}

/**
 * Reacts immediately to a user drag gesture: dragging the finger downward (`deltaY > 0`)
 * scrolls upward into history and releases the bottom pin right away so incoming tokens
 * never fight the user's gesture.
 */
fun onUserScrollDelta(
    state: ThreadScrollState,
    deltaY: Float,
    canScrollBackward: Boolean,
): ThreadScrollState {
    if (deltaY > 0f && canScrollBackward && state.pinnedToBottom) {
        return state.copy(pinnedToBottom = false, followUntilImeClosed = false)
    }
    return state
}

/**
 * Updates [ThreadScrollState] from viewport changes while distinguishing genuine reader
 * scrolling from streaming content growing at the bottom edge.
 */
fun onViewportChanged(
    state: ThreadScrollState,
    previous: ViewportMetrics?,
    current: ViewportMetrics,
    thresholdPx: Int,
    jumpingToBottom: Boolean,
): ThreadScrollState {
    if (!state.hasPositionedInitial) return state
    if (current.totalItemsCount <= 0) return state
    if (jumpingToBottom || state.followUntilImeClosed) return state

    val nearBottom = isNearBottom(current, thresholdPx)
    if (nearBottom) {
        if (state.pinnedToBottom) return state
        return if (!current.canScrollForward || !current.isScrollInProgress) {
            state.copy(pinnedToBottom = true)
        } else {
            state
        }
    }

    if (!state.pinnedToBottom) return state

    val grewAtBottom = !current.isScrollInProgress &&
        previous != null &&
        previous.totalItemsCount > 0 &&
        (current.firstVisibleKey?.let { it == previous.firstVisibleKey } ?: (current.firstVisibleIndex == previous.firstVisibleIndex)) &&
        current.firstVisibleOffset == previous.firstVisibleOffset &&
        (
            current.distanceToBottomPx > previous.distanceToBottomPx ||
                current.totalItemsCount > previous.totalItemsCount
            )

    return if (grewAtBottom) {
        state
    } else {
        state.copy(pinnedToBottom = false)
    }
}

/**
 * Re-pins the thread to the bottom edge when the user explicitly submits a new message,
 * even if they had previously scrolled up, expanded tool details, or opened the IME.
 */
fun onPromptSubmitted(state: ThreadScrollState, imeOpen: Boolean = false): ThreadScrollState =
    state.copy(pinnedToBottom = true, followUntilImeClosed = imeOpen)

fun shouldAutoFollow(state: ThreadScrollState, isScrollInProgress: Boolean): Boolean =
    state.pinnedToBottom && !isScrollInProgress

fun shouldShowScrollToBottom(
    state: ThreadScrollState,
    metrics: ViewportMetrics,
    thresholdPx: Int,
): Boolean = state.hasPositionedInitial &&
    metrics.totalItemsCount > 0 &&
    !state.pinnedToBottom &&
    !isNearBottom(metrics, thresholdPx)

/**
 * When jumping back to the bottom across a long history, pre-positions close to the tail
 * before animating the final span so the return feels crisp rather than sluggish.
 */
fun jumpPreScrollIndex(firstVisibleIndex: Int, targetIndex: Int, maxSmoothSpan: Int = 12): Int? {
    if (targetIndex <= 0 || targetIndex - firstVisibleIndex <= maxSmoothSpan) return null
    return (targetIndex - maxSmoothSpan).coerceAtLeast(0)
}
