package dev.bangent.app.ui.chat

import android.app.Application
import android.content.ClipboardManager
import android.content.Context
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasScrollToIndexAction
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.printToString
import androidx.test.core.app.ApplicationProvider
import com.github.takahirom.roborazzi.captureRoboImage
import dev.bangent.app.data.AppPreferences
import dev.bangent.app.data.BuiltinCommand
import dev.bangent.app.data.ChoicesDto
import dev.bangent.app.data.ModelDto
import dev.bangent.app.data.PickedFile
import dev.bangent.app.data.ToolOutput
import dev.bangent.app.data.TraceRange
import dev.bangent.app.data.ViewDto
import dev.bangent.app.ui.BangentPreviewSurface
import dev.bangent.app.ui.DeviceQualifiers
import dev.bangent.app.ui.assertMinTouchHeight
import dev.bangent.app.ui.assertMinTouchTarget
import dev.bangent.app.ui.previewFile
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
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
class ChatReadingUiTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val json = AppPreferences.json

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_412)
    fun sourceChatLinkOpensInAppAndKeepsAbsoluteUrlsExternal() {
        val id = "12345678-90ab-4cde-8fab-1234567890ab"
        val markdown = "[来源对话](/s/$id) [Other](/s/$id#msg) [Web](https://example.org/s/$id)"
        val view = json.decodeFromString<ViewDto>(
            """{"messages":[{"role":"assistant","content":[{"type":"text","text":${JsonPrimitive(markdown)}}]}]}""",
        )
        val chats = mutableListOf<String>()
        val urls = mutableListOf<String>()
        val handler = object : UriHandler {
            override fun openUri(uri: String) { urls += uri }
        }
        composeRule.setContent {
            CompositionLocalProvider(LocalUriHandler provides handler) {
                BangentPreviewSurface(darkTheme = false) {
                    ChatScreen(ChatUiState(loading = false, loaded = true, view = view), NoOpChatActions, {}, { chats += it }, {})
                }
            }
        }
        val node = composeRule.onNodeWithText("来源对话", substring = true).fetchSemanticsNode()
        val links = node.config[SemanticsProperties.Text].flatMap { it.getLinkAnnotations(0, it.length) }.map { it.item }
        assertEquals(2, links.size)
        composeRule.runOnIdle { links.forEach { it.linkInteractionListener?.onClick(it) } }
        assertEquals(listOf(id), chats)
        assertEquals(listOf("https://example.org/s/$id"), urls)
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_412)
    fun chatReading_streamingFenceTableDiffCopyAndImagePreview_lightEn412() {
        val openedUrls = mutableListOf<String>()
        val uriHandler = object : UriHandler {
            override fun openUri(uri: String) {
                openedUrls += uri
            }
        }
        val streamingCode = "fun keepReadingLocked(pinned: Boolean) = !pinned"
        val streamingMarkdown = """
            ## Reading & Gesture Summary

            Supports **bold with `MarkdownParser.kt`**, *italic*, ~~old snapshots~~, and [Design guide](https://bangent.dev/design).

            | Surface | Target | Scroll mode | Status |
            | :--- | :---: | :---: | ---: |
            | Code fence | `>=44dp` | Code scroll | Ready |
            | GFM table | `13sp` floor | Table scroll | Ready |

            ```diff
            --- a/MarkdownText.kt
            +++ b/MarkdownText.kt
            @@ -12,1 +12,2 @@
            -val unclosedAsRaw = true
            +val streamInContainer = true
            ```

            ```kotlin
            $streamingCode
        """.trimIndent()

        var closedFence by mutableStateOf(false)
        val viewFor: (Boolean) -> ViewDto = { closed ->
            val markdown = if (closed) "$streamingMarkdown\n```" else streamingMarkdown
            json.decodeFromString(
                ViewDto.serializer(),
                """
                {
                  "host": {"status": "running"},
                  "messages": [
                    {
                      "role": "user",
                      "content": [
                        {"type": "text", "text": "Inspect code copy, GFM table, and image preview."},
                        {"type": "image", "mimeType": "image/png", "data": "$SAMPLE_PNG_BASE64"}
                      ]
                    },
                    {
                      "role": "assistant",
                      "content": [
                        {"type": "text", "contentIndex": 0, "text": ${JsonPrimitive(markdown)}}
                      ]
                    }
                  ],
                  "state": {"model": {"provider": "anthropic", "id": "claude-sonnet-4", "name": "Claude Sonnet 4"}}
                }
                """.trimIndent(),
            )
        }

        var uiState by mutableStateOf(
            ChatUiState(
                loading = false,
                view = viewFor(false),
                title = "Reading polish",
                project = "bangent",
                choices = ChoicesDto(
                    models = listOf(ModelDto(provider = "anthropic", id = "claude-sonnet-4", name = "Claude Sonnet 4")),
                ),
            ),
        )

        composeRule.setContent {
            CompositionLocalProvider(LocalUriHandler provides uriHandler) {
                BangentPreviewSurface(darkTheme = false) {
                    ChatScreen(
                        state = uiState,
                        actions = NoOpChatActions,
                        onBack = {},
                        onOpen = {},
                        onFiles = {},
                    )
                }
            }
        }

        // Unclosed streaming code fence renders inside its code container with language tag and >=44dp copy button.
        composeRule.onNodeWithText("kotlin").assertIsDisplayed()
        composeRule.onNodeWithText(streamingCode, substring = true).assertIsDisplayed()
        composeRule.onNodeWithText("+val streamInContainer = true", substring = true).assertIsDisplayed()
        composeRule.onNodeWithText("Table scroll").assertIsDisplayed()

        // Closing the fence keeps the exact code block in place without layout breakage.
        closedFence = true
        uiState = uiState.copy(view = viewFor(closedFence))
        composeRule.waitForIdle()
        composeRule.onNodeWithText(streamingCode, substring = true).assertIsDisplayed()

        // Verify >=44dp touch targets and clipboard copy with elastic Copied state transition.
        val clipboard = ApplicationProvider.getApplicationContext<Context>()
            .getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager

        composeRule.onNodeWithContentDescription("Copy message").assertMinTouchTarget().performClick()
        assertTrue(clipboard.primaryClip?.getItemAt(0)?.text?.toString()?.contains("Reading & Gesture Summary") == true)

        composeRule.mainClock.autoAdvance = false
        val codeCopyButtons = composeRule.onAllNodesWithContentDescription("Copy code")
        assertTrue(codeCopyButtons.fetchSemanticsNodes().size >= 2)
        codeCopyButtons[1].assertMinTouchTarget().performClick()
        composeRule.runOnUiThread { Snapshot.sendApplyNotifications() }
        composeRule.mainClock.advanceTimeBy(120)
        assertEquals(streamingCode, clipboard.primaryClip?.getItemAt(0)?.text?.toString())
        composeRule.onNodeWithText("Copied").assertIsDisplayed()
        advanceFrames(2200)
        composeRule.onNodeWithText("Copied").assertDoesNotExist()
        composeRule.mainClock.autoAdvance = true

        // Capture dense reading visual evidence (light, EN, 412dp).
        composeRule.onRoot().captureRoboImage(previewFile("chat_reading_dense_light_en_412"))

        // Scroll to the user prompt, verify prompt copy >=44dp, and open/close fullscreen image preview.
        composeRule.onNode(hasScrollToIndexAction()).performScrollToIndex(0)
        composeRule.waitForIdle()
        composeRule.onNodeWithContentDescription("Copy prompt").assertMinTouchTarget().performClick()
        assertEquals(
            "Inspect code copy, GFM table, and image preview.",
            clipboard.primaryClip?.getItemAt(0)?.text?.toString(),
        )

        composeRule.waitUntil(timeoutMillis = 5_000L) {
            composeRule.onAllNodesWithContentDescription("Attached image 1").fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithContentDescription("Attached image 1").assertIsDisplayed().performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithContentDescription("Close image preview")
            .assertIsDisplayed()
            .assertMinTouchTarget()
            .performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithContentDescription("Close image preview").assertDoesNotExist()
        // Verify rendered external link annotation invokes LocalUriHandler cleanly.
        val linkNode = composeRule.onNodeWithText("Design guide", substring = true).fetchSemanticsNode()
        val designLink = linkNode.config[SemanticsProperties.Text]
            .flatMap { it.getLinkAnnotations(0, it.length) }
            .map { it.item }
            .filterIsInstance<LinkAnnotation.Url>()
            .firstOrNull { it.url == "https://bangent.dev/design" }
        assertNotNull(designLink)
        designLink!!.linkInteractionListener?.onClick(designLink)
        assertEquals(listOf("https://bangent.dev/design"), openedUrls)
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.ZH_DARK_360)
    fun chatReading_scrollLockAndLivePill_darkZh360() {
        composeRule.mainClock.autoAdvance = false

        var streamingSuffix by mutableStateOf("val step = 1")
        var uiState by mutableStateOf(
            ChatUiState(
                loading = false,
                view = longConversationView(streaming = true, streamingBody = streamingSuffix),
                title = "长对话滚动与回底",
                project = "bangent",
                choices = ChoicesDto(
                    models = listOf(ModelDto(provider = "anthropic", id = "claude-sonnet-4", name = "Claude Sonnet 4")),
                ),
            ),
        )

        composeRule.setContent {
            BangentPreviewSurface(darkTheme = true) {
                ChatScreen(
                    state = uiState,
                    actions = NoOpChatActions,
                    onBack = {},
                    onOpen = {},
                    onFiles = {},
                )
            }
        }

        advanceFrames(400)
        composeRule.onNodeWithText("val step = 1", substring = true).assertIsDisplayed()
        composeRule.onNodeWithContentDescription("回到底部").assertDoesNotExist()

        // Scroll up to history: reading position locks and live pill springs into view.
        composeRule.onNode(hasScrollToIndexAction()).performScrollToIndex(0)
        advanceFrames(500)
        composeRule.onNodeWithText("历史消息 1：请核对长列表阅读锁位。", substring = true).assertIsDisplayed()
        assertPillDisplayed("回到底部")

        // Capture visual evidence with scrolled-up live pill (dark, zh-rCN, 360dp).
        composeRule.onRoot().captureRoboImage(previewFile("chat_reading_pill_dark_zh_360"))

        // Incoming streaming tokens must NOT steal the reader's scroll position.
        streamingSuffix = "val step = 1\nval step2 = 2\nval step3 = 3"
        uiState = uiState.copy(view = longConversationView(streaming = true, streamingBody = streamingSuffix))
        advanceFrames(300)
        composeRule.onNodeWithText("历史消息 1：请核对长列表阅读锁位。", substring = true).assertIsDisplayed()
        composeRule.onNodeWithContentDescription("回到底部").assertIsDisplayed()

        // Clicking the pill smoothly scrolls back to the bottom and hides the pill.
        composeRule.onNodeWithContentDescription("回到底部").performClick()
        advanceFrames(2000)
        composeRule.onNodeWithText("val step3 = 3", substring = true).assertIsDisplayed()
        composeRule.onNodeWithContentDescription("回到底部").assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_412)
    fun chatReading_sendingWhileScrolledUpRepinsToBottomAndRevealsReply_lightEn412() {
        composeRule.mainClock.autoAdvance = false

        val prompt = "Check scroll-to-bottom on send"
        val reply = "Fresh reply visible immediately after send."
        var sendCount = 0
        var uiState by mutableStateOf(
            ChatUiState(
                loading = false,
                draft = prompt,
                view = longConversationView(streaming = false, streamingBody = ""),
                title = "Send repin check",
                project = "bangent",
                choices = ChoicesDto(
                    models = listOf(ModelDto(provider = "anthropic", id = "claude-sonnet-4", name = "Claude Sonnet 4")),
                ),
            ),
        )
        val actions = object : ChatActions by NoOpChatActions {
            override fun onDraftChange(text: String) {
                uiState = uiState.copy(draft = text)
            }

            override fun send(behavior: String?) {
                sendCount++
                uiState = uiState.copy(draft = "")
            }
        }

        composeRule.setContent {
            BangentPreviewSurface(darkTheme = false) {
                ChatScreen(
                    state = uiState,
                    actions = actions,
                    onBack = {},
                    onOpen = {},
                    onFiles = {},
                )
            }
        }

        advanceFrames(400)
        composeRule.onNodeWithText("第 10 轮回复", substring = true).assertIsDisplayed()
        composeRule.onNodeWithContentDescription("Scroll to bottom").assertDoesNotExist()

        // Scroll up into history: reading lock engages and scroll-to-bottom pill appears.
        composeRule.onNode(hasScrollToIndexAction()).performScrollToIndex(0)
        advanceFrames(500)
        composeRule.onNodeWithText("历史消息 1：请核对长列表阅读锁位。", substring = true).assertIsDisplayed()
        assertPillDisplayed("Scroll to bottom")

        // Without sending, incoming streaming output must NOT steal the reader's scroll position.
        uiState = uiState.copy(view = longConversationView(streaming = true, streamingBody = "val passive = 1"))
        advanceFrames(300)
        composeRule.onNodeWithText("历史消息 1：请核对长列表阅读锁位。", substring = true).assertIsDisplayed()
        composeRule.onNodeWithContentDescription("Scroll to bottom").assertIsDisplayed()

        // Clicking Send while scrolled up re-pins to bottom immediately and hides the pill.
        composeRule.onNodeWithContentDescription("Send").performClick()
        advanceFrames(600)
        assertEquals(1, sendCount)
        composeRule.onNodeWithContentDescription("Scroll to bottom").assertDoesNotExist()

        // Subsequent SSE user message + assistant reply auto-follow cleanly into view.
        uiState = uiState.copy(view = longConversationView(streaming = false, streamingBody = "", extraTurn = prompt to reply))
        advanceFrames(600)
        composeRule.onNodeWithText(reply, substring = true).assertIsDisplayed()
        composeRule.onNodeWithContentDescription("Scroll to bottom").assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_DARK_412)
    fun chatReading_denseTableCodeAndPill_darkEn412() {
        composeRule.setContent {
            BangentPreviewSurface(darkTheme = true) {
                ChatScreen(
                    state = ChatUiState(
                        loading = false,
                        view = denseMatrixView(chinese = false),
                        title = "Dense reading matrix",
                        project = "bangent",
                        choices = ChoicesDto(
                            models = listOf(ModelDto(provider = "anthropic", id = "claude-sonnet-4", name = "Claude Sonnet 4")),
                        ),
                    ),
                    actions = NoOpChatActions,
                    onBack = {},
                    onOpen = {},
                    onFiles = {},
                )
            }
        }

        composeRule.onNode(hasScrollToIndexAction()).performScrollToIndex(0)
        composeRule.waitForIdle()
        composeRule.onNodeWithContentDescription("Show more").assertIsDisplayed().assertMinTouchHeight()
        assertPillDisplayed("Scroll to bottom")
        composeRule.onAllNodesWithContentDescription("Copy code")[0].assertMinTouchTarget()

        composeRule.onRoot().captureRoboImage(previewFile("chat_reading_dense_dark_en_412"))
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.ZH_LIGHT_360)
    fun chatReading_denseTableCodeAndPill_lightZh360() {
        composeRule.setContent {
            BangentPreviewSurface(darkTheme = false) {
                ChatScreen(
                    state = ChatUiState(
                        loading = false,
                        view = denseMatrixView(chinese = true),
                        title = "高密度排版验收",
                        project = "bangent",
                        choices = ChoicesDto(
                            models = listOf(ModelDto(provider = "anthropic", id = "claude-sonnet-4", name = "Claude Sonnet 4")),
                        ),
                    ),
                    actions = NoOpChatActions,
                    onBack = {},
                    onOpen = {},
                    onFiles = {},
                )
            }
        }

        composeRule.onNode(hasScrollToIndexAction()).performScrollToIndex(0)
        composeRule.waitForIdle()
        composeRule.onNodeWithContentDescription("展开").assertIsDisplayed().assertMinTouchHeight()
        assertPillDisplayed("回到底部")
        composeRule.onAllNodesWithContentDescription("复制代码")[0].assertMinTouchTarget()

        composeRule.onRoot().captureRoboImage(previewFile("chat_reading_dense_light_zh_360"))
    }

    private fun assertPillDisplayed(description: String) {
        val matches = composeRule.onAllNodesWithContentDescription(description).fetchSemanticsNodes()
        if (matches.isEmpty()) {
            val tree = composeRule.onRoot(useUnmergedTree = false).printToString()
            throw AssertionError(
                "Expected bottom pill '$description' in semantics tree, found 0 nodes.\nSemantics tree:\n$tree",
            )
        }
        composeRule.onNodeWithContentDescription(description)
            .assertExists()
            .assertIsDisplayed()
            .assertMinTouchTarget()
    }

    private fun advanceFrames(totalMs: Long) {
        composeRule.runOnUiThread { Snapshot.sendApplyNotifications() }
        var remaining = totalMs
        while (remaining > 0) {
            val step = minOf(remaining, 32L)
            composeRule.mainClock.advanceTimeBy(step)
            remaining -= step
        }
    }

    private fun longConversationView(
        streaming: Boolean,
        streamingBody: String,
        extraTurn: Pair<String, String>? = null,
    ): ViewDto {
        val messages = buildString {
            append('[')
            for (i in 1..10) {
                if (i > 1) append(',')
                append(
                    """
                    {"role":"user","content":"历史消息 $i：请核对长列表阅读锁位。"},
                    {"role":"assistant","content":[{"type":"text","contentIndex":0,"text":"第 $i 轮回复：包含 **加粗**、`inlineCode` 与多行说明，确保列表高度足以触发滚动。"}]}
                    """.trimIndent(),
                )
            }
            if (extraTurn != null) {
                append(',')
                append(
                    """
                    {"role":"user","content":${JsonPrimitive(extraTurn.first)}},
                    {"role":"assistant","content":[{"type":"text","contentIndex":0,"text":${JsonPrimitive(extraTurn.second)}}]}
                    """.trimIndent(),
                )
            }
            append(']')
        }
        val streamText = "正在流式输出代码块：\n\n```kotlin\n$streamingBody"
        val streamingBlock = if (streaming) {
            ""","running":true,"streaming":{"role":"assistant","content":[{"type":"text","contentIndex":0,"text":${JsonPrimitive(streamText)}}]}"""
        } else {
            ""
        }
        return json.decodeFromString(
            ViewDto.serializer(),
            """{"host":{"status":"running"},"messages":$messages$streamingBlock,"state":{"model":{"provider":"anthropic","id":"claude-sonnet-4","name":"Claude Sonnet 4"}}}""",
        )
    }

    private fun denseMatrixView(chinese: Boolean): ViewDto {
        val denseReply = if (chinese) {
            """
            ### 核心指标与补丁核对

            支持 **粗体与 `MarkdownText.kt`**、*斜体*、~~旧逻辑~~ 以及 [设计规范](https://bangent.dev/design)。

            | 模块 | 触控热区 | 滚动方式 | 状态 |
            | :--- | :---: | :---: | ---: |
            | 代码围栏 | `44dp` | 局部横向滚动 | 已就绪 |
            | GFM 表格 | `13sp` | 局部横向滚动 | 已就绪 |
            | 回底胶囊 | `44dp` | 弹簧浮出 | 已就绪 |

            ```diff
            --- a/ChatScreen.kt
            +++ b/ChatScreen.kt
            @@ -430,2 +430,3 @@
            -val nearEnd = lastIndex >= total - 2
            +val nearEnd = isNearBottom(metrics, thresholdPx)
            +val locked = !scrollState.pinnedToBottom
            ```
            """.trimIndent()
        } else {
            """
            ### Core Reading & Gesture Matrix

            Supports **bold with `MarkdownText.kt`**, *italic*, ~~legacy layout~~, and [Design Guide](https://bangent.dev/design).

            | Module | Hit target | Scroll | Status |
            | :--- | :---: | :---: | ---: |
            | Code fence | `44dp` | Local horizontal | Ready |
            | GFM table | `13sp` | Local horizontal | Ready |
            | Bottom pill | `44dp` | Spring reveal | Ready |

            ```diff
            --- a/ChatScreen.kt
            +++ b/ChatScreen.kt
            @@ -430,2 +430,3 @@
            -val nearEnd = lastIndex >= total - 2
            +val nearEnd = isNearBottom(metrics, thresholdPx)
            +val locked = !scrollState.pinnedToBottom
            ```
            """.trimIndent()
        }

        val tailMessages = (1..8).joinToString(",") { idx ->
            val prompt = if (chinese) "后续轮次 $idx：保持列表高度超过一屏。" else "Follow-up turn $idx: extend thread height beyond viewport."
            val reply = if (chinese) "已确认第 $idx 轮内容排版清晰，无横向溢出。" else "Confirmed turn $idx layout stays within reading gutters."
            """{"role":"user","content":"$prompt"},{"role":"assistant","content":[{"type":"text","contentIndex":0,"text":"$reply"}]}"""
        }

        return json.decodeFromString(
            ViewDto.serializer(),
            """
            {
              "host": {"status": "running"},
              "messages": [
                {"role": "compactionSummary", "summary": "Prior context compacted cleanly."},
                {"role": "user", "content": ${JsonPrimitive(if (chinese) "请展示表格、Diff 与代码阅读效果。" else "Show dense table, diff, and code reading layout.")}},
                {"role": "assistant", "content": [{"type": "text", "contentIndex": 0, "text": ${JsonPrimitive(denseReply)}}]},
                $tailMessages
              ],
              "state": {"model": {"provider": "anthropic", "id": "claude-sonnet-4", "name": "Claude Sonnet 4"}}
            }
            """.trimIndent(),
        )
    }

    private object NoOpChatActions : ChatActions {
        override fun onDraftChange(text: String) = Unit
        override fun send(behavior: String?) = Unit
        override fun attach(files: List<PickedFile>) = Unit
        override fun removeAttachment(index: Int) = Unit
        override fun runCommand(command: BuiltinCommand) = Unit
        override fun chooseFork(entryId: String?) = Unit
        override fun setShared(shared: Boolean) = Unit
        override fun loadProjects() = Unit
        override fun moveTo(project: String) = Unit
        override fun searchMentions(query: String?) = Unit
        override fun askFile(path: String) = Unit
        override fun consumeOpened() = Unit
        override fun sharedPage(): String = ""
        override fun abort() = Unit
        override fun trust(choice: String) = Unit
        override fun answerValue(dialogId: String, value: String) = Unit
        override fun answerConfirmed(dialogId: String, confirmed: Boolean) = Unit
        override fun cancelDialog(dialogId: String) = Unit
        override fun loadChoices() = Unit
        override fun selectModel(provider: String, modelId: String) = Unit
        override fun selectThinking(level: String) = Unit
        override fun loadStats(quiet: Boolean) = Unit
        override fun rename(title: String) = Unit
        override fun archive(archived: Boolean) = Unit
        override fun delete() = Unit
        override fun compact() = Unit
        override fun dismissError() = Unit
        override suspend fun loadTrace(epoch: String, range: TraceRange): Map<Long, List<JsonObject>>? = null
        override suspend fun loadToolResult(callId: String): ToolOutput? = null
    }

    companion object {
        private const val SAMPLE_PNG_BASE64 =
            "iVBORw0KGgoAAAANSUhEUgAAABAAAAAMCAIAAADkharWAAAAFUlEQVR4nGPgLTlHEmIY1TCqATsCAA3s+0GryOjRAAAAAElFTkSuQmCC"
    }
}
