package dev.bangent.app.qa

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import dev.bangent.app.MainActivity
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.rules.RuleChain
import org.junit.runner.RunWith

/**
 * Layer 2 real-emulator E2E journey (runs with animations disabled).
 *
 * Drives the real [MainActivity] against an in-process [FakeBangentServer] through:
 * Connect -> Login -> Sessions -> Chat (code block, deferred trace/tool diff, real IME/Edge-to-edge,
 * live SSE prompt reply) -> Settings (in-app Simplified Chinese + Dark switch) -> Usage.
 */
@RunWith(AndroidJUnit4::class)
class BangentEmulatorE2eTest {
    private lateinit var server: FakeBangentServer

    private val harnessRule = object : ExternalResource() {
        override fun before() {
            resetAppState()
            server = FakeBangentServer().start()
        }

        override fun after() {
            if (::server.isInitialized) {
                server.close()
            }
        }
    }

    private val composeRule = createAndroidComposeRule<MainActivity>()

    @get:Rule
    val ruleChain: RuleChain = RuleChain.outerRule(harnessRule).around(composeRule)

    @Test
    fun fullJourney_connectLoginSessionsChatSettingsUsage_capturesRealDeviceScreens() {
        // 1. Connect screen + real Edge-to-edge status bar inset check.
        composeRule.waitUntilText("Your agent, your server")
        composeRule.onNodeWithText("Your agent, your server").assertIsDisplayed()
        val statusBarTop = statusBarInsetTopPx(composeRule.activity)
        assertTrue("Expected positive status bar inset in edge-to-edge mode, got $statusBarTop", statusBarTop > 0)
        composeRule.waitForIdle()
        captureDeviceScreenshot("01_connect")

        composeRule.onNode(hasSetTextAction()).performTextInput(server.origin)
        composeRule.onNodeWithText("Connect").assertIsEnabled().performClick()

        // 2. Login screen (wait until Connect transition has fully settled).
        composeRule.waitUntilText("Welcome back")
        composeRule.waitUntilTextGone("Your agent, your server")
        composeRule.onNodeWithText("Welcome back").assertIsDisplayed()
        composeRule.onNodeWithText("Email").assertIsDisplayed()
        composeRule.onNodeWithText("Password").assertIsDisplayed()
        composeRule.onNodeWithText("Sign in").assertIsDisplayed()
        composeRule.onNodeWithText(server.origin).assertIsDisplayed()
        composeRule.waitForIdle()
        captureDeviceScreenshot("02_login")

        composeRule.onAllNodes(hasSetTextAction())[0].performTextInput(FakeBangentServer.OWNER_EMAIL)
        composeRule.onAllNodes(hasSetTextAction())[1].performTextInput(FakeBangentServer.OWNER_PASSWORD)
        composeRule.onNodeWithText("Sign in").assertIsEnabled().performClick()

        // 3. Sessions list with bilingual English + CJK titles.
        composeRule.waitUntilText(FakeBangentServer.PRIMARY_SESSION_TITLE)
        composeRule.onNodeWithText("Chats").assertIsDisplayed()
        composeRule.onNodeWithText(FakeBangentServer.PRIMARY_SESSION_TITLE).assertIsDisplayed()
        composeRule.onNodeWithText(FakeBangentServer.SECONDARY_SESSION_TITLE).assertIsDisplayed()
        composeRule.waitForIdle()
        captureDeviceScreenshot("03_sessions")

        // 4. Chat screen: GFM table, code block copy action, and deferred trace & tool diff expansion.
        composeRule.onNodeWithText(FakeBangentServer.PRIMARY_SESSION_TITLE).performClick()
        composeRule.waitUntilText("nextReconnectDelayMs", substring = true)
        composeRule.onNodeWithText(FakeBangentServer.PRIMARY_SESSION_TITLE).assertIsDisplayed()
        composeRule.onNodeWithText("Attempt 1").assertIsDisplayed()
        composeRule.onNodeWithText("Foreground").assertIsDisplayed()
        composeRule.onNodeWithText("Bounded").assertIsDisplayed()

        composeRule.onNodeWithContentDescription("Show more").performClick()
        composeRule.waitUntilText("edit apps/android/app/src/main/java/dev/bangent/app/ui/chat/SessionSync.kt")
        composeRule.onNodeWithText("edit apps/android/app/src/main/java/dev/bangent/app/ui/chat/SessionSync.kt")
            .performClick()
        composeRule.waitUntilText("+private const val INITIAL_RETRY_MS = 1000L", substring = true)

        composeRule.onNodeWithContentDescription("Copy code").assertIsDisplayed().performClick()
        composeRule.waitUntilContentDescription("Copied")
        val copied = clipboardText().orEmpty()
        assertTrue("Expected code block copy to populate clipboard, got: $copied", copied.contains("nextReconnectDelayMs"))
        composeRule.waitForIdle()
        captureDeviceScreenshot("04_chat_code_and_tool")

        // 5. Chat composer: real IME / Edge-to-edge inset check + live SSE reply.
        val composer = composeRule.onNodeWithContentDescription("Message Bangent…")
        composer.performClick()
        val prompt = "请确认 Edge-to-edge 与中文排版正常"
        composer.performTextInput(prompt)
        showSoftKeyboard(composeRule.activity)
        val imeBottom = waitUntilImeVisible(composeRule.activity)
        composeRule.waitForIdle()

        assertTrue(
            "Expected IME soft keyboard inset to be visible on emulator, got $imeBottom",
            imeBottom > 0,
        )
        val sendButton = composeRule.onNodeWithContentDescription("Send")
        sendButton.assertIsDisplayed().assertIsEnabled()
        val rootHeightPx = composeRule.activity.window.decorView.height
        val sendBounds = sendButton.fetchSemanticsNode().boundsInWindow
        assertTrue(
            "Expected Send button inside window bounds: bottom=${sendBounds.bottom}, height=$rootHeightPx",
            sendBounds.bottom <= rootHeightPx.toFloat() + 4f,
        )
        val imeTop = (rootHeightPx - imeBottom).toFloat()
        assertTrue(
            "Expected Send button above IME: bottom=${sendBounds.bottom}, imeTop=$imeTop",
            sendBounds.bottom <= imeTop + 4f,
        )
        captureDeviceScreenshot("05_chat_ime_compose")

        sendButton.performClick()
        hideSoftKeyboard(composeRule.activity)
        waitUntilImeHidden(composeRule.activity)
        composeRule.waitUntilText(FakeBangentServer.DEFAULT_REPLY, substring = true)
        assertTrue("Expected prompt to be sent to server", server.sentPrompts.contains(prompt))
        assertTrue("Expected authenticated write to carry CSRF header", server.authenticatedWriteCsrfSeen.get())
        composeRule.waitForIdle()
        composeRule.onNodeWithText(FakeBangentServer.DEFAULT_REPLY, substring = true).assertIsDisplayed()
        assertTrue(
            "Expected no Reconnecting banner during healthy mock SSE",
            composeRule.onAllNodes(hasText("Reconnecting", substring = true)).fetchSemanticsNodes().isEmpty(),
        )
        captureDeviceScreenshot("06_chat_sent_reply")

        // 5b. Native Compose file browser: browse tree, open Kotlin code with one-tap copy, open Markdown, and return.
        composeRule.onNodeWithContentDescription("Open files").performClick()
        composeRule.waitUntilText("README.md")
        composeRule.onNodeWithText("Files").assertIsDisplayed()
        composeRule.onNodeWithText("src").assertIsDisplayed()
        composeRule.onNodeWithText("README.md").assertIsDisplayed()
        composeRule.waitForIdle()
        captureDeviceScreenshot("10_files_tree")

        composeRule.onNodeWithText("src").performClick()
        composeRule.waitUntilText("SessionSync.kt")
        composeRule.onNodeWithText("SessionSync.kt").performClick()
        composeRule.waitUntilText("computeReconnectWindowMs", substring = true)
        composeRule.onNodeWithText("src/SessionSync.kt").assertIsDisplayed()
        composeRule.onNodeWithContentDescription("Copy file").assertIsDisplayed().performClick()
        composeRule.waitUntilContentDescription("Copied")
        val copiedFile = clipboardText().orEmpty()
        assertTrue(
            "Expected native file viewer copy to populate clipboard, got: $copiedFile",
            copiedFile.contains("computeReconnectWindowMs"),
        )
        composeRule.waitForIdle()
        captureDeviceScreenshot("11_files_code_viewer")

        composeRule.onNodeWithContentDescription("Files").performClick()
        composeRule.waitUntilText("README.md")
        composeRule.onNodeWithText("README.md").performClick()
        composeRule.waitUntilText("Native Compose File Viewer", substring = true)
        composeRule.onNodeWithText("Source").assertIsDisplayed()
        composeRule.waitForIdle()
        captureDeviceScreenshot("12_files_markdown_viewer")

        composeRule.onNodeWithContentDescription("Files").performClick()
        composeRule.waitUntilText("README.md")
        composeRule.onNodeWithContentDescription("Back").performClick()
        composeRule.waitUntilText(FakeBangentServer.PRIMARY_SESSION_TITLE)
        composeRule.waitUntilTextGone("README.md")

        // 6. Settings: English/Light -> in-app Simplified Chinese + Dark appearance.
        composeRule.onNodeWithContentDescription("Back").performClick()
        composeRule.waitUntilContentDescription("Settings")
        composeRule.onNodeWithContentDescription("Settings").performClick()
        composeRule.waitUntilText("Claude Sonnet 4")
        composeRule.onNodeWithText("Settings").assertIsDisplayed()
        composeRule.waitForIdle()
        captureDeviceScreenshot("07_settings_en_light")

        composeRule.onNodeWithText("简体中文").performScrollTo().performClick()
        composeRule.waitUntilText("设置")
        composeRule.onNodeWithText("外观").assertIsDisplayed()
        composeRule.onNodeWithText("语言").assertIsDisplayed()
        composeRule.onNodeWithText("退出登录").assertIsDisplayed()

        composeRule.onNodeWithText("深色").performScrollTo().performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithText("简体中文").assertIsSelected()
        composeRule.onNodeWithText("深色").assertIsSelected()
        captureDeviceScreenshot("08_settings_zh_dark")

        // 7. Usage screen in Simplified Chinese + Dark theme.
        composeRule.onNodeWithContentDescription("返回").performClick()
        composeRule.waitUntilText("对话")
        composeRule.onNodeWithContentDescription("用量").performClick()
        composeRule.waitUntilText("近 12 个月")
        composeRule.onNodeWithText("按模型").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("claude-sonnet-4").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("近 12 个月").performScrollTo()
        val readoutText = composeRule.onNodeWithTag(HEATMAP_READOUT_TAG)
            .assertIsDisplayed()
            .fetchSemanticsNode()
            .config[SemanticsProperties.Text]
            .joinToString("") { it.text }
        assertTrue("Expected usage heatmap readout to contain active day tokens, got: $readoutText", readoutText.contains("64k"))
        composeRule.waitForIdle()
        captureDeviceScreenshot("09_usage_zh_dark")
    }

    private companion object {
        const val HEATMAP_READOUT_TAG = "usage_heatmap_readout"
    }
}
