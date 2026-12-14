package dev.bangent.app.ui.sessions

import android.app.Application
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeDown
import androidx.compose.ui.test.swipeLeft
import com.github.takahirom.roborazzi.captureRoboImage
import dev.bangent.app.data.ProjectDto
import dev.bangent.app.data.SessionResultDto
import dev.bangent.app.data.SessionSummaryDto
import dev.bangent.app.ui.BangentPreviewSurface
import dev.bangent.app.ui.DeviceQualifiers
import dev.bangent.app.ui.assertMinTouchHeight
import dev.bangent.app.ui.assertMinTouchTarget
import dev.bangent.app.ui.previewFile
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], application = Application::class)
class SessionsScreenUiTest {
    @get:Rule
    val composeRule = createComposeRule()

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_412)
    fun resultLabelsGiveConfirmationPriorityOverRunningAndError() {
        val reply = SessionSummaryDto(id = "a", title = "A", result = SessionResultDto("1", "reply"))
        val error = SessionSummaryDto(id = "b", title = "B", result = SessionResultDto("2", "error"))
        val waiting = error.copy(id = "c", title = "C", waiting = true, running = true)
        val state = SessionsUiState(loading = false, sessions = listOf(reply, error, waiting))
        composeRule.setContent {
            BangentPreviewSurface(darkTheme = false) {
                SessionsScreen(state, FakeSessionsActions(), {}, {})
            }
        }
        composeRule.onNodeWithText("New reply").assertIsDisplayed()
        composeRule.onNodeWithText("Failed").assertIsDisplayed()
        composeRule.onNodeWithText("Needs input").assertIsDisplayed()
        composeRule.onNodeWithContentDescription("Running").assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_412)
    fun sessionsScreen_emptyState_lightEn412() {
        val actions = FakeSessionsActions()
        val opened = mutableListOf<String>()

        composeRule.setContent {
            BangentPreviewSurface(darkTheme = false) {
                SessionsScreen(
                    state = SessionsUiState(
                        loading = false,
                        sessions = emptyList(),
                        projects = listOf(ProjectDto(id = ".", name = "workspace", path = "/workspace")),
                    ),
                    actions = actions,
                    onOpen = { opened += it },
                    onUsage = {},
                )
            }
        }

        composeRule.onNodeWithText("Chats").assertIsDisplayed()
        composeRule.onNodeWithText("No chats yet").assertIsDisplayed()
        composeRule.onNodeWithText("Start one and it will appear here.").assertIsDisplayed()
        composeRule.onNodeWithContentDescription("Refresh").assertMinTouchTarget()
        composeRule.onNodeWithContentDescription("Usage").assertMinTouchTarget()
        composeRule.onNodeWithText("New chat").assertMinTouchHeight()

        composeRule.onRoot().captureRoboImage(previewFile("sessions_empty_light_en_412"))

        composeRule.onNodeWithText("New chat").performClick()
        assertEquals(1, actions.createSessionCalls)
        assertEquals(listOf("s-created"), opened)
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.ZH_LIGHT_360)
    fun sessionsScreen_bilingualList_lightZh360_narrowWidth() {
        val actions = FakeSessionsActions()
        val opened = mutableListOf<String>()
        val now = System.currentTimeMillis()
        var uiState by mutableStateOf(
            SessionsUiState(
                loading = false,
                sessions = sampleSessions(now),
                projects = sampleProjects(),
            ),
        )
        actions.onQuery = { q -> uiState = uiState.copy(query = q) }

        composeRule.setContent {
            BangentPreviewSurface(darkTheme = false) {
                SessionsScreen(
                    state = uiState,
                    actions = actions,
                    onOpen = { opened += it },
                    onUsage = {},
                )
            }
        }

        composeRule.onNodeWithText("对话").assertIsDisplayed()
        composeRule.onNodeWithText("所有项目").assertIsDisplayed()
        composeRule.onNodeWithText("Android 客户端无头 UI 验证基建与视觉矩阵设计").assertIsDisplayed()
        composeRule.onNodeWithText("Refactor SSE stream reconnection backoff").assertIsDisplayed()
        composeRule.onNodeWithText("新对话").assertMinTouchHeight()

        composeRule.onRoot().captureRoboImage(previewFile("sessions_list_light_zh_360"))

        composeRule.onNodeWithText("Refactor SSE stream reconnection backoff").performClick()
        assertEquals(listOf("s-en-1"), opened)

        composeRule.onNode(hasSetTextAction()).performTextInput("Android")
        assertEquals(listOf("Android"), actions.queries)
        composeRule.onNodeWithText("Android 客户端无头 UI 验证基建与视觉矩阵设计").assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_DARK_412)
    fun sessionsScreen_bilingualList_darkEn412_standardWidth() {
        val actions = FakeSessionsActions()
        var usageOpened = 0
        val now = System.currentTimeMillis()

        composeRule.setContent {
            BangentPreviewSurface(darkTheme = true) {
                SessionsScreen(
                    state = SessionsUiState(
                        loading = false,
                        sessions = sampleSessions(now),
                        projects = sampleProjects(),
                        showArchived = true,
                    ),
                    actions = actions,
                    onOpen = {},
                    onUsage = { usageOpened++ },
                )
            }
        }

        composeRule.onNodeWithText("Chats").assertIsDisplayed()
        composeRule.onNodeWithText("All projects").assertIsDisplayed()
        composeRule.onNodeWithText("Android 客户端无头 UI 验证基建与视觉矩阵设计").assertIsDisplayed()
        composeRule.onNodeWithText("Release v0.9.0 checklist").assertIsDisplayed()

        composeRule.onRoot().captureRoboImage(previewFile("sessions_list_dark_en_412"))

        composeRule.onNodeWithContentDescription("Usage").performClick()
        assertEquals(1, usageOpened)
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_360)
    fun sessionsScreen_archivedExpandAndOneTapRestore_lightEn360() {
        val actions = FakeSessionsActions()
        val now = System.currentTimeMillis()
        var uiState by mutableStateOf(
            SessionsUiState(
                loading = false,
                sessions = sampleSessions(now),
                projects = sampleProjects(),
                showArchived = false,
                archivedCount = 1,
            ),
        )
        actions.onShowArchived = { show -> uiState = uiState.copy(showArchived = show) }
        actions.onArchive = { id, archived ->
            val nextCount = if (archived) uiState.archivedCount + 1 else (uiState.archivedCount - 1).coerceAtLeast(0)
            uiState = uiState.copy(
                sessions = uiState.sessions.map { if (it.id == id) it.copy(archived = archived) else it },
                archivedCount = nextCount,
                showArchived = if (!archived && nextCount == 0) false else uiState.showArchived,
            )
        }

        composeRule.setContent {
            BangentPreviewSurface(darkTheme = false) {
                SessionsScreen(
                    state = uiState,
                    actions = actions,
                    onOpen = {},
                    onUsage = {},
                )
            }
        }

        // Archived entry with live count is visible while collapsed; archived row is hidden.
        composeRule.onNodeWithTag(ARCHIVED_TOGGLE_TAG).assertIsDisplayed().assertMinTouchHeight()
        composeRule.onNodeWithText("Archived").assertIsDisplayed()
        composeRule.onNodeWithTag(ARCHIVED_COUNT_TAG, useUnmergedTree = true).assertIsDisplayed()
        composeRule.onNodeWithText("Release v0.9.0 checklist").assertDoesNotExist()

        // Expand archived section and verify >=44dp one-tap Restore action.
        composeRule.onNodeWithTag(ARCHIVED_TOGGLE_TAG).performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithText("Release v0.9.0 checklist").assertIsDisplayed()
        composeRule.onNodeWithTag("restore_session_s-arch-1").assertIsDisplayed().assertMinTouchHeight()
        composeRule.onRoot().captureRoboImage(previewFile("sessions_archived_light_en_360"))

        // One-tap Restore moves session back to active and removes archived section once count hits 0.
        composeRule.onNodeWithTag("restore_session_s-arch-1").performClick()
        composeRule.waitForIdle()
        assertEquals(listOf("s-arch-1" to false), actions.archiveCalls)
        composeRule.onNodeWithText("Release v0.9.0 checklist").assertIsDisplayed()
        composeRule.onNodeWithTag("restore_session_s-arch-1").assertDoesNotExist()
        composeRule.onNodeWithTag(ARCHIVED_TOGGLE_TAG).assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_DARK_360)
    fun sessionsScreen_archivedExpanded_darkEn360() {
        val now = System.currentTimeMillis()
        composeRule.setContent {
            BangentPreviewSurface(darkTheme = true) {
                SessionsScreen(
                    state = SessionsUiState(
                        loading = false,
                        sessions = sampleSessions(now),
                        projects = sampleProjects(),
                        showArchived = true,
                        archivedCount = 1,
                    ),
                    actions = FakeSessionsActions(),
                    onOpen = {},
                    onUsage = {},
                )
            }
        }

        composeRule.onNodeWithTag(ARCHIVED_TOGGLE_TAG).assertIsDisplayed().assertMinTouchHeight()
        composeRule.onNodeWithText("Release v0.9.0 checklist").assertIsDisplayed()
        composeRule.onNodeWithTag("restore_session_s-arch-1").assertIsDisplayed().assertMinTouchHeight()
        composeRule.onRoot().captureRoboImage(previewFile("sessions_archived_dark_en_360"))
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.ZH_LIGHT_360)
    fun sessionsScreen_archivedExpanded_lightZh360() {
        val now = System.currentTimeMillis()
        composeRule.setContent {
            BangentPreviewSurface(darkTheme = false) {
                SessionsScreen(
                    state = SessionsUiState(
                        loading = false,
                        sessions = sampleSessions(now),
                        projects = sampleProjects(),
                        showArchived = true,
                        archivedCount = 1,
                    ),
                    actions = FakeSessionsActions(),
                    onOpen = {},
                    onUsage = {},
                )
            }
        }

        composeRule.onNodeWithText("已归档").assertIsDisplayed()
        composeRule.onNodeWithText("恢复").assertIsDisplayed().assertMinTouchHeight()
        composeRule.onRoot().captureRoboImage(previewFile("sessions_archived_light_zh_360"))
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.ZH_DARK_360)
    fun sessionsScreen_archivedExpanded_darkZh360() {
        val now = System.currentTimeMillis()
        composeRule.setContent {
            BangentPreviewSurface(darkTheme = true) {
                SessionsScreen(
                    state = SessionsUiState(
                        loading = false,
                        sessions = sampleSessions(now),
                        projects = sampleProjects(),
                        showArchived = true,
                        archivedCount = 1,
                    ),
                    actions = FakeSessionsActions(),
                    onOpen = {},
                    onUsage = {},
                )
            }
        }

        composeRule.onNodeWithText("已归档").assertIsDisplayed()
        composeRule.onNodeWithText("恢复").assertIsDisplayed().assertMinTouchHeight()
        composeRule.onRoot().captureRoboImage(previewFile("sessions_archived_dark_zh_360"))
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_412)
    fun sessionsScreen_pullToRefresh_triggersRefreshAndShowsDotLatticeIndicator() {
        composeRule.mainClock.autoAdvance = false
        val actions = FakeSessionsActions()
        val now = System.currentTimeMillis()
        var uiState by mutableStateOf(
            SessionsUiState(
                loading = false,
                refreshing = false,
                sessions = sampleSessions(now),
                projects = sampleProjects(),
            ),
        )
        actions.onRefresh = { uiState = uiState.copy(refreshing = true) }

        composeRule.setContent {
            BangentPreviewSurface(darkTheme = false) {
                SessionsScreen(
                    state = uiState,
                    actions = actions,
                    onOpen = {},
                    onUsage = {},
                )
            }
        }

        composeRule.mainClock.advanceTimeBy(32)
        composeRule.onNodeWithTag(PULL_REFRESH_INDICATOR_TAG).assertDoesNotExist()
        composeRule.onNodeWithTag(SESSIONS_LIST_TAG).performTouchInput {
            swipeDown(startY = top + 24f, endY = bottom - 24f)
        }
        composeRule.runOnUiThread { Snapshot.sendApplyNotifications() }
        composeRule.mainClock.advanceTimeBy(120)
        composeRule.mainClock.advanceTimeBy(250)

        assertEquals(1, actions.refreshCalls)
        composeRule.onNodeWithTag(PULL_REFRESH_INDICATOR_TAG).assertIsDisplayed()
        composeRule.onNodeWithContentDescription("Refreshing…").assertIsDisplayed()

        composeRule.runOnUiThread {
            uiState = uiState.copy(refreshing = false)
            Snapshot.sendApplyNotifications()
        }
        composeRule.mainClock.advanceTimeBy(120)
        composeRule.mainClock.advanceTimeBy(500)
        composeRule.onNodeWithTag(PULL_REFRESH_INDICATOR_TAG).assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_412)
    fun sessionsScreen_swipeLeftArchiveAndUndo_restoresSessionWithMin44dpTarget() {
        composeRule.mainClock.autoAdvance = false
        val actions = FakeSessionsActions()
        val now = System.currentTimeMillis()
        var uiState by mutableStateOf(
            SessionsUiState(
                loading = false,
                sessions = sampleSessions(now),
                projects = sampleProjects(),
                archivedCount = 1,
            ),
        )
        actions.onArchive = { id, archived ->
            val nextCount = if (archived) uiState.archivedCount + 1 else (uiState.archivedCount - 1).coerceAtLeast(0)
            uiState = uiState.copy(
                sessions = uiState.sessions.map { if (it.id == id) it.copy(archived = archived) else it },
                archivedCount = nextCount,
            )
        }

        composeRule.setContent {
            BangentPreviewSurface(darkTheme = false) {
                SessionsScreen(
                    state = uiState,
                    actions = actions,
                    onOpen = {},
                    onUsage = {},
                )
            }
        }

        composeRule.mainClock.advanceTimeBy(32)
        composeRule.onNodeWithTag("session_row_s-en-1").performTouchInput { swipeLeft() }
        composeRule.runOnUiThread { Snapshot.sendApplyNotifications() }
        composeRule.mainClock.advanceTimeBy(64)
        composeRule.mainClock.advanceTimeBy(350)

        assertEquals(listOf("s-en-1" to true), actions.archiveCalls)
        composeRule.onNodeWithText("Refactor SSE stream reconnection backoff").assertDoesNotExist()
        composeRule.onNodeWithTag(ARCHIVE_UNDO_BAR_TAG).assertIsDisplayed()
        composeRule.onNodeWithText("Chat archived").assertIsDisplayed()
        composeRule.onNodeWithTag(ARCHIVE_UNDO_BUTTON_TAG).assertIsDisplayed().assertMinTouchTarget()

        composeRule.onNodeWithTag(ARCHIVE_UNDO_BUTTON_TAG).performClick()
        composeRule.runOnUiThread { Snapshot.sendApplyNotifications() }
        composeRule.mainClock.advanceTimeBy(64)
        composeRule.mainClock.advanceTimeBy(350)

        assertEquals(listOf("s-en-1" to true, "s-en-1" to false), actions.archiveCalls)
        composeRule.onNodeWithText("Refactor SSE stream reconnection backoff").assertIsDisplayed()
        composeRule.onNodeWithTag(ARCHIVE_UNDO_BAR_TAG).assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.ZH_LIGHT_360)
    fun sessionsScreen_swipeLeftArchivedRow_restoresAndSupportsUndo() {
        composeRule.mainClock.autoAdvance = false
        val actions = FakeSessionsActions()
        val now = System.currentTimeMillis()
        var uiState by mutableStateOf(
            SessionsUiState(
                loading = false,
                sessions = sampleSessions(now),
                projects = sampleProjects(),
                showArchived = true,
                archivedCount = 1,
            ),
        )
        actions.onArchive = { id, archived ->
            val nextCount = if (archived) uiState.archivedCount + 1 else (uiState.archivedCount - 1).coerceAtLeast(0)
            uiState = uiState.copy(
                sessions = uiState.sessions.map { if (it.id == id) it.copy(archived = archived) else it },
                archivedCount = nextCount,
                showArchived = if (!archived && nextCount == 0) false else uiState.showArchived,
            )
        }

        composeRule.setContent {
            BangentPreviewSurface(darkTheme = false) {
                SessionsScreen(
                    state = uiState,
                    actions = actions,
                    onOpen = {},
                    onUsage = {},
                )
            }
        }

        composeRule.mainClock.advanceTimeBy(32)
        composeRule.onNodeWithTag("session_row_s-arch-1").performTouchInput { swipeLeft() }
        composeRule.runOnUiThread { Snapshot.sendApplyNotifications() }
        composeRule.mainClock.advanceTimeBy(64)
        composeRule.mainClock.advanceTimeBy(350)

        assertEquals(listOf("s-arch-1" to false), actions.archiveCalls)
        composeRule.onNodeWithTag(ARCHIVE_UNDO_BAR_TAG).assertIsDisplayed()
        composeRule.onNodeWithText("对话已恢复").assertIsDisplayed()
        composeRule.onNodeWithTag(ARCHIVE_UNDO_BUTTON_TAG).assertIsDisplayed().assertMinTouchTarget()

        composeRule.onNodeWithTag(ARCHIVE_UNDO_BUTTON_TAG).performClick()
        composeRule.runOnUiThread { Snapshot.sendApplyNotifications() }
        composeRule.mainClock.advanceTimeBy(64)
        composeRule.mainClock.advanceTimeBy(350)

        assertEquals(listOf("s-arch-1" to false, "s-arch-1" to true), actions.archiveCalls)
        composeRule.onNodeWithTag(ARCHIVE_UNDO_BAR_TAG).assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_360)
    fun sessionsScreen_undoBar_lightEn360() = captureUndoBarPreview(
        darkTheme = false,
        previewName = "sessions_undo_light_en_360",
        expectedBannerText = "Chat archived",
        expectedUndoText = "Undo",
    )

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_DARK_360)
    fun sessionsScreen_undoBar_darkEn360() = captureUndoBarPreview(
        darkTheme = true,
        previewName = "sessions_undo_dark_en_360",
        expectedBannerText = "Chat archived",
        expectedUndoText = "Undo",
    )

    @Test
    @Config(qualifiers = DeviceQualifiers.ZH_LIGHT_360)
    fun sessionsScreen_undoBar_lightZh360() = captureUndoBarPreview(
        darkTheme = false,
        previewName = "sessions_undo_light_zh_360",
        expectedBannerText = "对话已归档",
        expectedUndoText = "撤销",
    )

    @Test
    @Config(qualifiers = DeviceQualifiers.ZH_DARK_360)
    fun sessionsScreen_undoBar_darkZh360() = captureUndoBarPreview(
        darkTheme = true,
        previewName = "sessions_undo_dark_zh_360",
        expectedBannerText = "对话已归档",
        expectedUndoText = "撤销",
    )

    private fun captureUndoBarPreview(
        darkTheme: Boolean,
        previewName: String,
        expectedBannerText: String,
        expectedUndoText: String,
    ) {
        composeRule.mainClock.autoAdvance = false
        val actions = FakeSessionsActions()
        val now = System.currentTimeMillis()
        var uiState by mutableStateOf(
            SessionsUiState(
                loading = false,
                sessions = sampleSessions(now),
                projects = sampleProjects(),
                archivedCount = 1,
            ),
        )
        actions.onArchive = { id, archived ->
            val nextCount = if (archived) uiState.archivedCount + 1 else (uiState.archivedCount - 1).coerceAtLeast(0)
            uiState = uiState.copy(
                sessions = uiState.sessions.map { if (it.id == id) it.copy(archived = archived) else it },
                archivedCount = nextCount,
            )
        }

        composeRule.setContent {
            BangentPreviewSurface(darkTheme = darkTheme) {
                SessionsScreen(
                    state = uiState,
                    actions = actions,
                    onOpen = {},
                    onUsage = {},
                )
            }
        }

        composeRule.mainClock.advanceTimeBy(32)
        composeRule.onNodeWithTag("session_row_s-en-1").performTouchInput { swipeLeft() }
        composeRule.runOnUiThread { Snapshot.sendApplyNotifications() }
        composeRule.mainClock.advanceTimeBy(64)
        composeRule.mainClock.advanceTimeBy(350)

        composeRule.onNodeWithTag(ARCHIVE_UNDO_BAR_TAG).assertIsDisplayed()
        composeRule.onNodeWithText(expectedBannerText).assertIsDisplayed()
        composeRule.onNodeWithText(expectedUndoText).assertIsDisplayed()
        composeRule.onNodeWithTag(ARCHIVE_UNDO_BUTTON_TAG).assertMinTouchTarget()
        composeRule.onRoot().captureRoboImage(previewFile(previewName))
    }

    private fun sampleProjects(): List<ProjectDto> = listOf(
        ProjectDto(id = "bangent", name = "bangent", path = "/workspace/bangent"),
        ProjectDto(id = "notes", name = "研究笔记", path = "/workspace/notes"),
    )

    private fun sampleSessions(now: Long): List<SessionSummaryDto> = listOf(
        SessionSummaryDto(
            id = "s-zh-1",
            title = "Android 客户端无头 UI 验证基建与视觉矩阵设计",
            project = "bangent",
            hasMessages = true,
            updatedAt = now - 10 * 60_000L,
        ),
        SessionSummaryDto(
            id = "s-en-1",
            title = "Refactor SSE stream reconnection backoff",
            project = "bangent",
            hasMessages = true,
            updatedAt = now - 95 * 60_000L,
        ),
        SessionSummaryDto(
            id = "s-zh-2",
            title = "整理部署文档与反代 WebSocket 配置",
            project = "notes",
            hasMessages = true,
            updatedAt = now - 6 * 3600_000L,
        ),
        SessionSummaryDto(
            id = "s-arch-1",
            title = "Release v0.9.0 checklist",
            project = "bangent",
            archived = true,
            hasMessages = true,
            updatedAt = now - 48 * 3600_000L,
        ),
    )

    private class FakeSessionsActions : SessionsActions {
        var refreshCalls = 0
        var createSessionCalls = 0
        val queries = mutableListOf<String>()
        val archiveCalls = mutableListOf<Pair<String, Boolean>>()
        var onRefresh: () -> Unit = {}
        var onQuery: (String) -> Unit = {}
        var onShowArchived: (Boolean) -> Unit = {}
        var onArchive: (String, Boolean) -> Unit = { _, _ -> }

        override fun refresh() {
            refreshCalls++
            onRefresh()
        }
        override fun loadMore() = Unit
        override fun setProject(project: String?) = Unit
        override fun setQuery(query: String) {
            queries += query
            onQuery(query)
        }
        override fun setShowArchived(show: Boolean) {
            onShowArchived(show)
        }
        override fun createSession(onCreated: (String) -> Unit) {
            createSessionCalls++
            onCreated("s-created")
        }
        override fun createProject(name: String) = Unit
        override fun deleteProject(id: String) = Unit
        override fun rename(id: String, title: String) = Unit
        override fun archive(id: String, archived: Boolean) {
            archiveCalls += id to archived
            onArchive(id, archived)
        }
        override fun delete(id: String) = Unit
        override fun dismissError() = Unit
    }
}
