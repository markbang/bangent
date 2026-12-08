package dev.bangent.app.ui.chat

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.lazy.LazyListLayoutInfo
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import dev.bangent.app.R
import dev.bangent.app.data.HistoryProblem
import dev.bangent.app.data.HistorySearchState
import dev.bangent.app.data.HistorySelection
import dev.bangent.app.data.SearchPhase
import dev.bangent.app.ui.components.DotLattice
import dev.bangent.app.ui.components.QuietButton
import dev.bangent.app.ui.theme.Bangent
import dev.bangent.app.ui.theme.TextStyles

internal const val EARLIER_ITEM_KEY = "history_earlier"
internal const val HISTORY_END_ITEM_KEY = "history_end"
internal const val CHAT_HISTORY_START_TAG = "chat_history_start"
internal const val CHAT_HISTORY_END_TAG = "chat_history_end"

/** How many viewport heights from an end of the thread its next page is read. */
internal const val READ_AHEAD_SCREENS = 1.5f

/**
 * Whether each end of a lazy list is within [READ_AHEAD_SCREENS] of the viewport. Rows that are not laid out are counted
 * at the height of the ones that are.
 */
internal fun LazyListLayoutInfo.endsInReach(): Pair<Boolean, Boolean> {
    val visible = visibleItemsInfo
    if (visible.isEmpty()) return false to false
    val row = visible.sumOf { it.size }.toFloat() / visible.size
    val margin = (viewportEndOffset - viewportStartOffset) * READ_AHEAD_SCREENS
    val first = visible.first()
    val last = visible.last()
    val above = (viewportStartOffset - first.offset) + first.index * row
    val below = (last.offset + last.size - viewportEndOffset) + (totalItemsCount - 1 - last.index) * row
    return (above <= margin) to (below <= margin)
}

internal fun HistorySearchState.selectedHitIndex(): Int = when (val current = selection) {
    is HistorySelection.Loading -> hits.indexOf(current.hit)
    is HistorySelection.Located -> hits.indexOf(current.location.hit)
    is HistorySelection.Failed -> hits.indexOf(current.hit)
    HistorySelection.None -> -1
}

@Composable
internal fun HistorySearchStatus(state: HistorySearchState, onContinue: () -> Unit, onRetry: () -> Unit, onReturn: () -> Unit) {
    val loading = state.selection is HistorySelection.Loading || state.selection == HistorySelection.None &&
        (state.phase == SearchPhase.Scanning || state.phase == SearchPhase.Refreshing)
    val (message, action) = when (state.selection) {
        is HistorySelection.Loading -> R.string.history_locating to R.string.cancel
        is HistorySelection.Located -> R.string.history_showing_match to R.string.history_return
        is HistorySelection.Failed -> R.string.history_location_failed to R.string.retry
        HistorySelection.None -> when (state.phase) {
            SearchPhase.Scanning -> R.string.history_searching to null
            SearchPhase.Refreshing -> R.string.history_refreshing to null
            SearchPhase.Paused -> (if (state.hits.isEmpty()) R.string.history_no_matches_segment else R.string.history_search_paused) to R.string.history_continue
            SearchPhase.Complete -> when {
                state.noMatches -> R.string.history_no_matches to null
                state.hits.isEmpty() -> R.string.history_no_matches_segment to null
                else -> return
            }
            SearchPhase.Retry -> (if (state.problem == HistoryProblem.Changed) R.string.history_search_changed else R.string.history_search_ready) to R.string.retry
            SearchPhase.Failed -> when (state.problem) {
                HistoryProblem.InvalidQuery -> R.string.history_invalid_query to null
                HistoryProblem.NotReady -> R.string.history_not_ready to R.string.retry
                else -> R.string.history_search_failed to R.string.retry
            }
            SearchPhase.Idle -> return
        }
    }
    val click = when (action) {
        R.string.history_continue -> onContinue
        R.string.retry -> onRetry
        else -> onReturn
    }
    HistoryStatusRow(message, loading, action, click)
}

/** An end of the loaded thread: empty while the next page is not needed, then its progress or failure. */
@Composable
internal fun HistoryEdge(state: EarlierHistory, tag: String, onRetry: () -> Unit) {
    Box(Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag(tag)) {
        when (state) {
            EarlierHistory.Ready -> Unit
            EarlierHistory.Loading -> HistoryStatusRow(R.string.history_loading, true)
            EarlierHistory.Failed -> HistoryStatusRow(R.string.history_unavailable, false, R.string.retry, onRetry)
            EarlierHistory.Changed -> HistoryStatusRow(R.string.history_search_changed, false, R.string.history_refresh, onRetry)
        }
    }
}

@Composable
private fun HistoryStatusRow(message: Int, busy: Boolean, action: Int? = null, onClick: () -> Unit = {}) {
    val colors = Bangent.colors
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(horizontal = 12.dp)
            .semantics { liveRegion = LiveRegionMode.Polite },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (busy) DotLattice(size = 16.dp, color = colors.ink2, label = null)
        Text(stringResource(message), Modifier.weight(1f), style = TextStyles.caption, color = colors.ink2)
        action?.let { QuietButton(stringResource(it), onClick = onClick) }
    }
}
