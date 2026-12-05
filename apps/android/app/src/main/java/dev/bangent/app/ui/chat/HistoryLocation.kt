package dev.bangent.app.ui.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.dp
import dev.bangent.app.R
import dev.bangent.app.data.SavedHistoryFocus
import dev.bangent.app.data.SavedHistoryLocation
import dev.bangent.app.data.TextMatchRange
import dev.bangent.app.data.Transcript
import dev.bangent.app.data.UserImage
import dev.bangent.app.data.ViewDto
import dev.bangent.app.ui.components.findMarkdownProsePosition
import dev.bangent.app.ui.components.highlightSavedRange
import dev.bangent.app.ui.theme.Bangent
import dev.bangent.app.ui.theme.TextStyles

internal const val CHAT_HISTORY_FOCUS_TAG = "chat_history_focus"

@Composable
internal fun HistoryLocation(
    location: SavedHistoryLocation,
    actions: ChatActions,
    onPreviewImage: (UserImage) -> Unit,
) {
    val blocks = remember(location) { Transcript.blocks(ViewDto(messages = location.page.messages), location.base) }
    val target = blocks.indexOfFirst { it.id == location.focus.expand.blockId }
    val state = rememberLazyListState(initialFirstVisibleItemIndex = target.coerceAtLeast(0))
    LazyColumn(
        state = state,
        modifier = Modifier.fillMaxSize().background(Bangent.colors.paper).pointerInput(Unit) {
            awaitPointerEventScope { while (true) awaitPointerEvent() }
        },
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 16.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        items(blocks, key = { it.id }, contentType = { it::class }) { block ->
            Column {
                if (block.id == location.focus.expand.blockId) SavedPassage(location.focus)
                TranscriptBlock(
                    block = block,
                    pending = false,
                    traceEpoch = null,
                    actions = actions,
                    onPreviewImage = onPreviewImage,
                    savedLocation = location,
                )
            }
        }
    }
}

internal data class SavedPassage(val text: String, val range: TextMatchRange)

internal fun SavedHistoryFocus.passage(): SavedPassage {
    fun splitsPair(at: Int) = at in 1 until sourceText.length && sourceText[at - 1].isHighSurrogate() && sourceText[at].isLowSurrogate()
    var start = (sourceRange.start - 56).coerceAtLeast(0)
    if (start > 0) {
        val line = sourceText.lastIndexOf('\n', sourceRange.start - 1) + 1
        if (line > start && line < sourceRange.start) start = line
    }
    if (splitsPair(start)) start--
    var end = (sourceRange.endExclusive + 72).coerceAtMost(sourceText.length)
    if (splitsPair(end)) end++
    val prefix = if (start == 0 || sourceText[start - 1] == '\n') "" else "…"
    val suffix = if (end == sourceText.length) "" else "…"
    val selected = TextMatchRange(prefix.length + sourceRange.start - start, prefix.length + sourceRange.endExclusive - start)
    return SavedPassage(prefix + sourceText.substring(start, end) + suffix, selected)
}

@Composable
private fun SavedPassage(focus: SavedHistoryFocus) {
    val passage = remember(focus) { focus.passage() }
    val usesSource = remember(focus) {
        focus.displayRange == null && (!focus.markdown || findMarkdownProsePosition(focus.sourceText, focus.sourceRange) == null)
    }
    val colors = Bangent.colors
    val text = remember(passage, colors) { highlightSavedRange(AnnotatedString(passage.text), colors, passage.range) }
    Column(Modifier.background(colors.surface2).padding(8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(stringResource(if (usesSource) R.string.history_saved_source else R.string.history_saved_match), style = TextStyles.caption, color = colors.ink2)
        SelectionContainer {
            Text(text, Modifier.testTag(CHAT_HISTORY_FOCUS_TAG), style = if (focus.markdown && focus.code == null && !usesSource) TextStyles.body else TextStyles.mono, color = colors.ink)
        }
    }
}
