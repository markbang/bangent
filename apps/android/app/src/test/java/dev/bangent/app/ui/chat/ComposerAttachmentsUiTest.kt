package dev.bangent.app.ui.chat

import android.app.Application
import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.net.Uri
import android.util.Base64
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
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
import dev.bangent.app.data.pickedFileFromBytes
import dev.bangent.app.ui.BangentPreviewSurface
import dev.bangent.app.ui.DeviceQualifiers
import dev.bangent.app.ui.assertMinTouchHeight
import dev.bangent.app.ui.assertMinTouchTarget
import dev.bangent.app.ui.previewFile
import kotlinx.serialization.json.JsonObject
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
class ComposerAttachmentsUiTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val json = AppPreferences.json

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_360)
    fun composerAttachments_thumbnailsPreviewClipboardPasteAndRemove_lightEn360() {
        val sampleImage = pickedFileFromBytes("ui-mockup.png", "image/png", samplePngBytes())
        val samplePdf = pickedFileFromBytes("architecture-spec.pdf", "application/pdf", ByteArray(48 * 1024) { 1 })
        var pasteClicks = 0
        var uiState by mutableStateOf(
            sampleChatState(
                title = "Design review",
                draft = "Compare this screenshot with the spec.",
                attachments = listOf(sampleImage, samplePdf),
            ),
        )
        val actions = object : ChatActions by NoOpChatActions {
            override fun removeAttachment(index: Int) {
                uiState = uiState.copy(attachments = uiState.attachments.filterIndexed { at, _ -> at != index })
            }
        }

        // Populate system ClipboardManager with an image MIME description to verify live detection.
        val app = ApplicationProvider.getApplicationContext<Context>()
        val clipboard = app.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        clipboard.setPrimaryClip(
            ClipData(
                ClipDescription("screenshot", arrayOf("image/png")),
                ClipData.Item(Uri.parse("content://dev.bangent.test/clip/screenshot.png")),
            ),
        )

        composeRule.setContent {
            BangentPreviewSurface(darkTheme = false) {
                ChatScreen(
                    state = uiState,
                    actions = actions,
                    onBack = {},
                    onOpen = {},
                    onFiles = {},
                    onPasteClipboardImageOverride = { pasteClicks++ },
                )
            }
        }

        composeRule.waitUntil(timeoutMillis = 5_000L) {
            AttachmentThumbnailCache.get(sampleImage.id) != null
        }
        composeRule.waitForIdle()

        // Verify >=44dp targets across photo picker, file picker, clipboard paste, thumbnail preview, and remove actions.
        composeRule.onNodeWithContentDescription("Add photos").assertIsDisplayed().assertMinTouchTarget()
        composeRule.onNodeWithContentDescription("Add files").assertIsDisplayed().assertMinTouchTarget()
        composeRule.onNodeWithText("Paste image").assertIsDisplayed().assertMinTouchHeight()
        composeRule.onNodeWithText("architecture-spec.pdf").assertIsDisplayed()
        composeRule.onNodeWithText("PDF · 48.0 KB").assertIsDisplayed()
        composeRule.onNodeWithContentDescription("Preview ui-mockup.png").assertIsDisplayed().assertMinTouchTarget()
        composeRule.onNodeWithContentDescription("Remove ui-mockup.png").assertIsDisplayed().assertMinTouchTarget()
        composeRule.onNodeWithContentDescription("Remove architecture-spec.pdf").assertIsDisplayed().assertMinTouchTarget()

        composeRule.onRoot().captureRoboImage(previewFile("chat_attachments_light_en_360"))

        // Tap thumbnail to open fullscreen preview dialog and close via >=44dp close button.
        composeRule.onNodeWithContentDescription("Preview ui-mockup.png").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithContentDescription("Close image preview")
            .assertIsDisplayed()
            .assertMinTouchTarget()
            .performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithContentDescription("Close image preview").assertDoesNotExist()

        // Tap restrained clipboard paste chip.
        composeRule.onNodeWithText("Paste image").performClick()
        assertEquals(1, pasteClicks)

        // Remove the image attachment cleanly.
        composeRule.onNodeWithContentDescription("Remove ui-mockup.png").performClick()
        composeRule.waitForIdle()
        assertEquals(listOf("architecture-spec.pdf"), uiState.attachments.map { it.name })
        composeRule.onNodeWithContentDescription("Preview ui-mockup.png").assertDoesNotExist()

        clipboard.setPrimaryClip(ClipData.newPlainText("", ""))
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.ZH_DARK_360)
    fun composerAttachments_bilingualAndTouchTargets_darkZh360() {
        val sampleImage = pickedFileFromBytes("截图预览.png", "image/png", samplePngBytes())
        val sampleJson = pickedFileFromBytes("tokens.json", "application/json", ByteArray(2048) { 2 })
        val uiState = sampleChatState(
            title = "多模态附件核对",
            draft = "请结合截图和配置检查深色配色。",
            attachments = listOf(sampleImage, sampleJson),
        )

        composeRule.setContent {
            BangentPreviewSurface(darkTheme = true) {
                ChatScreen(
                    state = uiState,
                    actions = NoOpChatActions,
                    onBack = {},
                    onOpen = {},
                    onFiles = {},
                    hasClipboardImageOverride = true,
                    onPasteClipboardImageOverride = {},
                )
            }
        }

        composeRule.waitUntil(timeoutMillis = 5_000L) {
            AttachmentThumbnailCache.get(sampleImage.id) != null
        }
        composeRule.waitForIdle()

        composeRule.onNodeWithContentDescription("选择图片").assertIsDisplayed().assertMinTouchTarget()
        composeRule.onNodeWithContentDescription("添加文件").assertIsDisplayed().assertMinTouchTarget()
        composeRule.onNodeWithText("粘贴剪贴板图片").assertIsDisplayed().assertMinTouchHeight()
        composeRule.onNodeWithText("tokens.json").assertIsDisplayed()
        composeRule.onNodeWithText("JSON · 2.0 KB").assertIsDisplayed()
        composeRule.onNodeWithContentDescription("移除 截图预览.png").assertIsDisplayed().assertMinTouchTarget()
        composeRule.onNodeWithContentDescription("移除 tokens.json").assertIsDisplayed().assertMinTouchTarget()

        composeRule.onRoot().captureRoboImage(previewFile("chat_attachments_dark_zh_360"))
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_DARK_360)
    fun composerAttachments_darkEn360() {
        val sampleImage = pickedFileFromBytes("dark-preview.png", "image/png", samplePngBytes())
        val sampleLog = pickedFileFromBytes("crash-trace.log", "text/plain", ByteArray(1536) { 3 })
        val uiState = sampleChatState(
            title = "Attachment check",
            draft = "Inspect attached screenshot and log.",
            attachments = listOf(sampleImage, sampleLog),
        )

        composeRule.setContent {
            BangentPreviewSurface(darkTheme = true) {
                ChatScreen(
                    state = uiState,
                    actions = NoOpChatActions,
                    onBack = {},
                    onOpen = {},
                    onFiles = {},
                    hasClipboardImageOverride = true,
                    onPasteClipboardImageOverride = {},
                )
            }
        }

        composeRule.waitUntil(timeoutMillis = 5_000L) {
            AttachmentThumbnailCache.get(sampleImage.id) != null
        }
        composeRule.waitForIdle()
        composeRule.onNodeWithText("LOG · 1.5 KB").assertIsDisplayed()
        composeRule.onRoot().captureRoboImage(previewFile("chat_attachments_dark_en_360"))
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.ZH_LIGHT_360)
    fun composerAttachments_lightZh360() {
        val sampleImage = pickedFileFromBytes("页面截图.png", "image/png", samplePngBytes())
        val sampleDoc = pickedFileFromBytes("设计说明.md", "text/markdown", ByteArray(3072) { 4 })
        val uiState = sampleChatState(
            title = "浅色附件预览",
            draft = "请核对圆角、间距与 44dp 移除热区。",
            attachments = listOf(sampleImage, sampleDoc),
        )

        composeRule.setContent {
            BangentPreviewSurface(darkTheme = false) {
                ChatScreen(
                    state = uiState,
                    actions = NoOpChatActions,
                    onBack = {},
                    onOpen = {},
                    onFiles = {},
                    hasClipboardImageOverride = true,
                    onPasteClipboardImageOverride = {},
                )
            }
        }

        composeRule.waitUntil(timeoutMillis = 5_000L) {
            AttachmentThumbnailCache.get(sampleImage.id) != null
        }
        composeRule.waitForIdle()
        composeRule.onNodeWithText("MD · 3.0 KB").assertIsDisplayed()
        composeRule.onRoot().captureRoboImage(previewFile("chat_attachments_light_zh_360"))
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_360)
    fun cancelAddingRestoresControls_lightEn360() = assertCancelAdding(
        pending = "Adding attachments…", cancel = "Cancel adding", send = "Send", attach = "Add files",
        darkTheme = false, preview = "chat_attachment_cancel_light_en_360",
    )

    @Test
    @Config(qualifiers = DeviceQualifiers.ZH_DARK_360)
    fun cancelAddingRestoresControls_darkZh360() = assertCancelAdding(
        pending = "正在添加附件…", cancel = "取消添加", send = "发送", attach = "添加文件",
        darkTheme = true, preview = "chat_attachment_cancel_dark_zh_360",
    )

    private fun assertCancelAdding(pending: String, cancel: String, send: String, attach: String, darkTheme: Boolean, preview: String) {
        val doc = pickedFileFromBytes("design.pdf", "application/pdf", byteArrayOf(1))
        var uiState by mutableStateOf(sampleChatState("Design review", "Keep this draft", listOf(doc)).copy(addingAttachments = true))
        val actions = object : ChatActions by NoOpChatActions {
            override fun cancelAttachmentPick() {
                uiState = uiState.copy(addingAttachments = false)
            }
        }
        composeRule.setContent {
            BangentPreviewSurface(darkTheme = darkTheme) {
                ChatScreen(state = uiState, actions = actions, onBack = {}, onOpen = {}, onFiles = {})
            }
        }
        composeRule.onNodeWithText(pending).assertIsDisplayed()
        composeRule.onNodeWithContentDescription(send).assertIsNotEnabled()
        composeRule.onNodeWithContentDescription(attach).assertIsNotEnabled()
        val cancelButton = composeRule.onNodeWithText(cancel).assertIsDisplayed().assertIsEnabled().assertMinTouchTarget()
        composeRule.onRoot().captureRoboImage(previewFile(preview))
        cancelButton.performClick()
        composeRule.onNodeWithText(cancel).assertDoesNotExist()
        composeRule.onNodeWithText(pending).assertDoesNotExist()
        composeRule.onNodeWithText("Keep this draft").assertIsDisplayed()
        composeRule.onNodeWithText("design.pdf").assertIsDisplayed()
        composeRule.onNodeWithContentDescription(send).assertIsEnabled()
        composeRule.onNodeWithContentDescription(attach).assertIsEnabled()
    }

    private fun sampleChatState(title: String, draft: String, attachments: List<PickedFile>): ChatUiState {
        val view = json.decodeFromString(
            ViewDto.serializer(),
            """
            {
              "host": {"status": "running"},
              "messages": [
                {"role": "user", "content": "Review the pending multimodal attachments before sending."},
                {
                  "role": "assistant",
                  "content": [
                    {"type": "text", "contentIndex": 0, "text": "Attach screenshots or files below and tap any thumbnail to inspect it before sending."}
                  ]
                }
              ],
              "state": {"model": {"provider": "anthropic", "id": "claude-sonnet-4", "name": "Claude Sonnet 4"}}
            }
            """.trimIndent(),
        )
        return ChatUiState(
            loading = false,
            view = view,
            title = title,
            project = "bangent",
            draft = draft,
            attachments = attachments,
            choices = ChoicesDto(
                models = listOf(ModelDto(provider = "anthropic", id = "claude-sonnet-4", name = "Claude Sonnet 4")),
            ),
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

        private fun samplePngBytes(): ByteArray = Base64.decode(SAMPLE_PNG_BASE64, Base64.DEFAULT)
    }
}
