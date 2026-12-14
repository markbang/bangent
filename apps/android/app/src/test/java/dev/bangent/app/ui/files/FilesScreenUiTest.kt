package dev.bangent.app.ui.files

import android.app.Application
import android.content.ClipboardManager
import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.test.core.app.ApplicationProvider
import com.github.takahirom.roborazzi.captureRoboImage
import dev.bangent.app.R
import dev.bangent.app.data.DirectoryEntryDto
import dev.bangent.app.data.RecentEditDto
import dev.bangent.app.ui.BangentPreviewSurface
import dev.bangent.app.ui.DeviceQualifiers
import dev.bangent.app.ui.assertMinTouchHeight
import dev.bangent.app.ui.assertMinTouchTarget
import dev.bangent.app.ui.previewFile
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], application = Application::class)
class FilesScreenUiTest {
    @get:Rule
    val composeRule = createComposeRule()

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_360)
    fun filesViewer_nativeCodeHorizontalCopyAndTruncation_lightEn360() {
        val code = """
            package dev.bangent.app.ui.files

            fun formatPreviewHeader(path: String, lines: Int, bytes: Long): String {
                return "${'$'}path · ${'$'}lines lines · ${'$'}{formatFileSize(bytes)} // long horizontal line for scrolling verification"
            }
        """.trimIndent()
        val actions = FakeFilesActions()
        val state = FilesUiState(
            viewing = "apps/android/FilePreview.kt",
            content = FileContent.Text(
                text = code,
                kind = TextPreviewKind.Code,
                language = "kotlin",
                totalLines = 1840,
                shownLines = 1500,
                totalBytes = 148_480,
                truncated = true,
            ),
        )

        composeRule.setContent {
            BangentPreviewSurface(darkTheme = false) {
                FilesScreen(state = state, viewModel = actions, onClose = {})
            }
        }

        composeRule.onNodeWithText("apps/android/FilePreview.kt").assertIsDisplayed()
        composeRule.onNodeWithText("kotlin · 1840 lines · 145.0 KB").assertIsDisplayed()
        composeRule.onNodeWithText("formatPreviewHeader", substring = true).assertIsDisplayed()
        composeRule.onNodeWithText("Showing first 1500 of 1840 lines (145.0 KB total).").assertIsDisplayed()

        composeRule.onNodeWithContentDescription("Files").assertMinTouchTarget()
        composeRule.onNodeWithContentDescription("Refresh preview").assertMinTouchTarget()
        val copyButton = composeRule.onNodeWithContentDescription("Copy file").assertMinTouchTarget()

        // Capture settled Light EN 360dp code viewer screenshot before flipping copy state.
        composeRule.onRoot().captureRoboImage(previewFile("files_code_light_en_360"))

        val clipboard = ApplicationProvider.getApplicationContext<Context>()
            .getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        composeRule.mainClock.autoAdvance = false
        copyButton.performClick()
        composeRule.runOnUiThread { Snapshot.sendApplyNotifications() }
        composeRule.mainClock.advanceTimeBy(120)
        assertEquals(code, clipboard.primaryClip?.getItemAt(0)?.text?.toString())
        composeRule.onNodeWithContentDescription("Copied").assertIsDisplayed()
        advanceFrames(2200)
        composeRule.onNodeWithContentDescription("Copy file").assertIsDisplayed()
        composeRule.mainClock.autoAdvance = true

        composeRule.onNodeWithContentDescription("Refresh preview").performClick()
        composeRule.onNodeWithContentDescription("Files").performClick()
        assertEquals(1, actions.refreshCalls)
        assertEquals(1, actions.backCalls)
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.ZH_DARK_360)
    fun filesViewer_nativeMarkdownRenderAndSourceToggle_darkZh360() {
        val markdown = """
            ## 原生文件查看器

            已彻底移除 WebView，使用 **Compose** 复用共享 token 与 `MarkdownText`。

            | 类型 | 策略 | 状态 |
            | :--- | :--- | ---: |
            | Markdown | 原生渲染 + 源码切换 | 就绪 |
            | Diff | 语义增删着色 | 就绪 |

            ```diff
            --- a/FilesScreen.kt
            +++ b/FilesScreen.kt
            -StaticPage(content.html)
            +CodeFileViewer(content)
            ```
        """.trimIndent()

        val state = FilesUiState(
            viewing = "docs/ANDROID_FILES.md",
            content = FileContent.Text(
                text = markdown,
                kind = TextPreviewKind.Markdown,
                language = "markdown",
                totalLines = 16,
                shownLines = 16,
                totalBytes = markdown.toByteArray().size,
                truncated = false,
            ),
        )

        composeRule.setContent {
            BangentPreviewSurface(darkTheme = true) {
                FilesScreen(state = state, viewModel = FakeFilesActions(), onClose = {})
            }
        }

        composeRule.onNodeWithText("原生文件查看器", substring = true).assertIsDisplayed()
        composeRule.onNodeWithText("原生渲染 + 源码切换").assertIsDisplayed()
        composeRule.onNodeWithText("+CodeFileViewer(content)", substring = true).assertIsDisplayed()
        composeRule.onNodeWithContentDescription("复制文件").assertMinTouchTarget()
        val sourceToggle = composeRule.onNodeWithText("源码").assertIsDisplayed().assertMinTouchHeight()

        composeRule.onRoot().captureRoboImage(previewFile("files_markdown_dark_zh_360"))

        // Toggle into raw Markdown source mode and back to rendered preview.
        sourceToggle.performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithText("预览").assertIsDisplayed().assertMinTouchHeight()
        composeRule.onNodeWithText("## 原生文件查看器", substring = true).assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_DARK_360)
    fun filesViewer_diffAndBinaryNotice_darkEn360() {
        val diffText = """
            --- a/FilesScreen.kt
            +++ b/FilesScreen.kt
            @@ -190,2 +190,2 @@
            -is FileContent.Html -> StaticPage(content.html)
            +is FileContent.Text -> CodeFileViewer(content)
        """.trimIndent()

        var state by mutableStateOf(
            FilesUiState(
                viewing = "changes.diff",
                content = FileContent.Text(
                    text = diffText,
                    kind = TextPreviewKind.Diff,
                    language = "diff",
                    totalLines = 5,
                    shownLines = 5,
                    totalBytes = diffText.length,
                    truncated = false,
                ),
            ),
        )

        composeRule.setContent {
            BangentPreviewSurface(darkTheme = true) {
                FilesScreen(state = state, viewModel = FakeFilesActions(), onClose = {})
            }
        }

        composeRule.onNodeWithText("+is FileContent.Text -> CodeFileViewer(content)", substring = true).assertIsDisplayed()
        composeRule.onNodeWithText("+1 -1", substring = true).assertIsDisplayed()

        // Switch to binary file notice and verify calm guidance + Dark EN 360dp snapshot.
        state = state.copy(
            viewing = "assets/archive.bin",
            content = FileContent.Failed(R.string.files_binary),
        )
        composeRule.waitForIdle()
        composeRule.onNodeWithText("Binary file.").assertIsDisplayed()
        composeRule.onNodeWithText("Binary files cannot be displayed as text.").assertIsDisplayed()
        composeRule.onNodeWithContentDescription("Copy file").assertDoesNotExist()

        composeRule.onRoot().captureRoboImage(previewFile("files_binary_dark_en_360"))
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.ZH_LIGHT_360)
    fun filesTree_browseExpandAndOpen_lightZh360() {
        val actions = FakeFilesActions()
        val state = FilesUiState(
            directories = mapOf(
                "" to Listing.Loaded(
                    listOf(
                        DirectoryEntryDto("src", "folder"),
                        DirectoryEntryDto("README.md", "file"),
                        DirectoryEntryDto("changes.diff", "file"),
                    ),
                ),
                "src" to Listing.Loaded(
                    listOf(
                        DirectoryEntryDto("FilesScreen.kt", "file"),
                        DirectoryEntryDto("Composer.kt", "file"),
                    ),
                ),
            ),
            expanded = setOf("src"),
        )

        composeRule.setContent {
            BangentPreviewSurface(darkTheme = false) {
                FilesScreen(state = state, viewModel = actions, onClose = {})
            }
        }

        composeRule.onNodeWithText("文件").assertIsDisplayed()
        composeRule.onNodeWithText("src").assertIsDisplayed().assertMinTouchHeight()
        composeRule.onNodeWithText("FilesScreen.kt").assertIsDisplayed().assertMinTouchHeight()
        composeRule.onNodeWithText("README.md").assertIsDisplayed().assertMinTouchHeight()

        composeRule.onRoot().captureRoboImage(previewFile("files_tree_light_zh_360"))

        composeRule.onNodeWithText("FilesScreen.kt").performClick()
        assertEquals(listOf("src/FilesScreen.kt"), actions.openedPaths)
        assertTrue(actions.toggledDirs.isEmpty())
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_360)
    fun recentEditsPreviewByPathAndLinkOnlyToOtherChats() {
        val actions = FakeFilesActions()
        val chats = mutableListOf<String>()
        val root = Listing.Loaded(
            entries = listOf(DirectoryEntryDto("README.md")),
            recent = (1..5).map { RecentEditDto("dir$it/main.kt", "s$it", "Chat $it") },
        )
        var state by mutableStateOf(FilesUiState(sessionId = "s1", directories = mapOf("" to root)))
        composeRule.setContent {
            BangentPreviewSurface(darkTheme = false) {
                FilesScreen(state, actions, onClose = {}, onOpenChat = { chats += it })
            }
        }
        composeRule.onNodeWithText("Recent edits").assertIsDisplayed()
        composeRule.onNodeWithText("dir4/main.kt").assertIsDisplayed()
        composeRule.onNodeWithText("dir5/main.kt").assertDoesNotExist()
        composeRule.onNodeWithText("README.md").assertIsDisplayed()
        composeRule.onNodeWithText("dir2/main.kt").performClick()
        composeRule.onNodeWithContentDescription("Open source chat: Chat 1").assertDoesNotExist()
        composeRule.onNodeWithContentDescription("Open source chat: Chat 2").performClick()
        assertEquals(listOf("dir2/main.kt"), actions.openedPaths)
        assertEquals(listOf("s2"), chats)

        composeRule.runOnIdle { state = state.copy(query = "read", results = listOf("README.md")) }
        composeRule.onNodeWithText("Recent edits").assertDoesNotExist()
        composeRule.runOnIdle { state = FilesUiState(directories = mapOf("" to root.copy(recent = emptyList()))) }
        composeRule.onNodeWithText("Recent edits").assertDoesNotExist()
        composeRule.onNodeWithText("README.md").assertIsDisplayed()
    }

    private fun advanceFrames(totalMs: Long, stepMs: Long = 16L) {
        var elapsed = 0L
        while (elapsed < totalMs) {
            composeRule.runOnUiThread { Snapshot.sendApplyNotifications() }
            composeRule.mainClock.advanceTimeBy(stepMs)
            elapsed += stepMs
        }
        composeRule.runOnUiThread { Snapshot.sendApplyNotifications() }
    }

    private class FakeFilesActions : FilesActions {
        val toggledDirs = mutableListOf<String>()
        val openedPaths = mutableListOf<String>()
        var refreshCalls = 0
        var backCalls = 0

        override fun toggle(dir: String) {
            toggledDirs += dir
        }

        override fun setQuery(query: String) = Unit

        override fun open(path: String) {
            openedPaths += path
        }

        override fun refresh() {
            refreshCalls++
        }

        override fun back() {
            backCalls++
        }
    }
}
