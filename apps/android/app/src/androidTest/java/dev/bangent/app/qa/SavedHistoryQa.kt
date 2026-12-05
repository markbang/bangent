package dev.bangent.app.qa

import android.app.Activity
import android.os.SystemClock
import android.util.Log
import android.view.KeyEvent
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.click
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.isDisplayed
import androidx.compose.ui.test.junit4.ComposeTestRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue

internal const val HISTORY_QA_LOG = "BangentHistoryQa"
internal const val SEARCH_OPEN_TAG = "chat_search_open"
internal const val SEARCH_BAR_TAG = "chat_search_bar"
internal const val SEARCH_INPUT_TAG = "chat_search_input"
internal const val SEARCH_COUNTER_TAG = "chat_search_counter"
internal const val SEARCH_NEXT_TAG = "chat_search_next"
internal const val SEARCH_CLOSE_TAG = "chat_search_close"
private const val HISTORY_FOCUS_TAG = "chat_history_focus"
private const val EARLIER_TAG = "chat_earlier"
private const val THREAD_TAG = "chat_thread"
private const val COMPOSER = "Message Bangent…"
private const val QUERY = "jitter"

internal fun ComposeTestRule.prepareLiveReading(activity: Activity, draft: String): Float {
    onNodeWithContentDescription(COMPOSER).performTextInput(draft)
    hideSoftKeyboard(activity)
    waitUntilImeHidden(activity)
    onNodeWithTag(THREAD_TAG).performScrollToIndex(0)
    return liveReadingTop()
}

internal fun ComposeTestRule.liveReadingTop(): Float = onNodeWithText(FakeBangentServer.RECENT_PROMPT)
    .assertIsDisplayed().fetchSemanticsNode().boundsInWindow.top

internal fun ComposeTestRule.assertLiveReading(draft: String, expectedTop: Float) {
    onNodeWithTag(SEARCH_BAR_TAG).assertDoesNotExist()
    assertEquals("Returning from saved history moved the live message", expectedTop, liveReadingTop(), 2f)
    val text = onNodeWithContentDescription(COMPOSER).assertIsDisplayed()
        .fetchSemanticsNode().config[SemanticsProperties.EditableText]
    assertEquals("Returning from saved history changed the draft", draft, text.text)
}

internal fun ComposeTestRule.openHistorySearch(query: String) {
    onNodeWithTag(SEARCH_OPEN_TAG).assertIsDisplayed().performTouchInput { click() }
    waitUntilNode(hasTestTag(SEARCH_BAR_TAG))
    onNodeWithTag(SEARCH_INPUT_TAG).performTextInput(query)
}

internal fun ComposeTestRule.waitForHistoryCount(count: String) {
    waitUntil(timeoutMillis = 10_000L) {
        onAllNodes(hasTestTag(SEARCH_COUNTER_TAG), useUnmergedTree = true).fetchSemanticsNodes().singleOrNull()
            ?.config?.get(SemanticsProperties.Text)?.singleOrNull()?.text == count
    }
}

internal fun ComposeTestRule.selectOlderRepeatedMatch(server: FakeBangentServer, recording: Boolean = false) {
    val historyBefore = server.historyRequests.toList()
    val searchBefore = server.searchCursors.size
    if (recording) Log.i(HISTORY_QA_LOG, "history-search-open")
    openHistorySearch(QUERY)
    waitForHistoryCount("2")
    waitUntil(timeoutMillis = 10_000L) { server.searchCursors.size >= searchBefore + 2 }
    onNodeWithTag(HISTORY_FOCUS_TAG).assertDoesNotExist()
    assertEquals(listOf(null, FakeBangentServer.SEARCH_CONTINUATION), server.searchCursors.drop(searchBefore))
    assertEquals("Typing search must not read transcript pages", historyBefore, server.historyRequests.toList())

    val expectedText = FakeBangentServer.OLDEST_HISTORY_MESSAGE
    for ((index, offset) in listOf(expectedText.indexOf(QUERY), expectedText.lastIndexOf(QUERY)).withIndex()) {
        onNodeWithTag(SEARCH_NEXT_TAG).assertIsDisplayed().performTouchInput { click() }
        waitUntilNode(hasTestTag(HISTORY_FOCUS_TAG), useUnmergedTree = true, timeoutMs = 10_000L)
        onNodeWithTag(SEARCH_COUNTER_TAG).assertTextEquals("${index + 1} / 2")
        val highlighted = onNodeWithTag(HISTORY_FOCUS_TAG, useUnmergedTree = true).assertIsDisplayed()
            .fetchSemanticsNode().config[SemanticsProperties.Text].single()
        assertEquals(expectedText, highlighted.text)
        val span = highlighted.spanStyles.single()
        assertEquals("Selected the wrong occurrence", offset, span.start)
        assertEquals(offset + QUERY.length, span.end)
        if (recording) {
            Log.i(HISTORY_QA_LOG, "history-match-${index + 1}")
            SystemClock.sleep(if (index == 0) 850L else 1_300L)
        }
    }
    val matchPage = FakeBangentServer.HistoryRead("e1:1", "e1", "summary", null)
    assertEquals("Only the selected old page may be read for each occurrence", historyBefore + listOf(matchPage, matchPage), server.historyRequests.toList())
}

internal fun ComposeTestRule.backFromSavedHistory(activity: Activity) {
    waitUntilImeHidden(activity)
    assertEquals("Match selection should dismiss the IME before Android Back", 0, imeInsetBottomPx(activity))
    val instrumentation = InstrumentationRegistry.getInstrumentation()
    instrumentation.sendKeyDownUpSync(KeyEvent.KEYCODE_BACK)
    onNodeWithTag(HISTORY_FOCUS_TAG).assertDoesNotExist()
    onNodeWithTag(SEARCH_BAR_TAG).assertIsDisplayed()
    liveReadingTop()
    instrumentation.sendKeyDownUpSync(KeyEvent.KEYCODE_BACK)
    onNodeWithTag(SEARCH_BAR_TAG).assertDoesNotExist()
}

internal fun ComposeTestRule.loadOneEarlierHistoryPage(server: FakeBangentServer) {
    val historyBefore = server.historyRequests.toList()
    onNodeWithTag(THREAD_TAG).performScrollToIndex(0)
    val top = liveReadingTop()
    val earlier = onNodeWithTag(EARLIER_TAG)
    earlier.assertIsDisplayed().performClick()
    waitUntil(timeoutMillis = 10_000L) {
        server.historyRequests.size > historyBefore.size && !earlier.isDisplayed() &&
            !onNodeWithText("Loading earlier messages…").isDisplayed()
    }
    assertEquals("Prepending history moved the live message", top, liveReadingTop(), 2f)
    onNodeWithTag(THREAD_TAG).performScrollToIndex(0)
    waitUntilText("Saved history row 40", timeoutMs = 10_000L)
    onNodeWithText("Saved history row 40").assertIsDisplayed()
    earlier.assertIsDisplayed()
    val expected = FakeBangentServer.HistoryRead("e1:56", "e1", "summary", null)
    assertEquals("Only one earlier history page may be requested", historyBefore + expected, server.historyRequests.toList())
    assertTrue("Fixture must omit the oldest message even after this read", !onNodeWithText(FakeBangentServer.OLDEST_HISTORY_MESSAGE).isDisplayed())
}
