package dev.bangent.app.ui.sessions

import android.app.Application
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import com.github.takahirom.roborazzi.captureRoboImage
import dev.bangent.app.data.ProjectDto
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
                    onSettings = {},
                    onUsage = {},
                )
            }
        }

        composeRule.onNodeWithText("Chats").assertIsDisplayed()
        composeRule.onNodeWithText("No chats yet").assertIsDisplayed()
        composeRule.onNodeWithText("Start one and it will appear here.").assertIsDisplayed()
        composeRule.onNodeWithContentDescription("Refresh").assertMinTouchTarget()
        composeRule.onNodeWithContentDescription("Usage").assertMinTouchTarget()
        composeRule.onNodeWithContentDescription("Settings").assertMinTouchTarget()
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
                    onSettings = {},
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
        var settingsOpened = 0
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
                    onSettings = { settingsOpened++ },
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
        composeRule.onNodeWithContentDescription("Settings").performClick()
        assertEquals(1, usageOpened)
        assertEquals(1, settingsOpened)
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
        var createSessionCalls = 0
        val queries = mutableListOf<String>()
        var onQuery: (String) -> Unit = {}

        override fun refresh() = Unit
        override fun loadMore() = Unit
        override fun setProject(project: String?) = Unit
        override fun setQuery(query: String) {
            queries += query
            onQuery(query)
        }
        override fun setShowArchived(show: Boolean) = Unit
        override fun createSession(onCreated: (String) -> Unit) {
            createSessionCalls++
            onCreated("s-created")
        }
        override fun createProject(name: String) = Unit
        override fun deleteProject(id: String) = Unit
        override fun rename(id: String, title: String) = Unit
        override fun archive(id: String, archived: Boolean) = Unit
        override fun delete(id: String) = Unit
        override fun dismissError() = Unit
    }
}
