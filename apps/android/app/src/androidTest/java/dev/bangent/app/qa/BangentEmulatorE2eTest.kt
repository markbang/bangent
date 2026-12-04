package dev.bangent.app.qa

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasTestTag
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

        // 3. Sessions list with bilingual English + CJK titles and archived count entry.
        composeRule.waitUntilText(FakeBangentServer.PRIMARY_SESSION_TITLE)
        composeRule.onNodeWithText("Chats").assertIsDisplayed()
        composeRule.onNodeWithText(FakeBangentServer.PRIMARY_SESSION_TITLE).assertIsDisplayed()
        composeRule.onNodeWithText(FakeBangentServer.SECONDARY_SESSION_TITLE).assertIsDisplayed()
        composeRule.onNodeWithTag(SESSIONS_ARCHIVED_TOGGLE_TAG).assertIsDisplayed()
        composeRule.onNodeWithText("Archived").assertIsDisplayed()
        composeRule.waitForIdle()
        captureDeviceScreenshot("03_sessions")

        // 3b. Archived sessions: expand list, one-tap restore from list, open archived chat, restore from banner, sync back.
        composeRule.onNodeWithTag(SESSIONS_ARCHIVED_TOGGLE_TAG).performClick()
        composeRule.waitUntilText(FakeBangentServer.ARCHIVED_SESSION_TITLE)
        composeRule.onNodeWithText(FakeBangentServer.ARCHIVED_SECONDARY_SESSION_TITLE).assertIsDisplayed()
        val secondaryRestoreTag = "restore_session_${FakeBangentServer.ARCHIVED_SECONDARY_SESSION_ID}"
        composeRule.onNodeWithTag(secondaryRestoreTag).assertIsDisplayed()
        composeRule.waitForIdle()
        captureDeviceScreenshot("13_sessions_archived_expanded")

        composeRule.onNodeWithTag(secondaryRestoreTag).performClick()
        composeRule.waitUntil(timeoutMillis = 15_000L) {
            composeRule.onAllNodes(hasTestTag(secondaryRestoreTag)).fetchSemanticsNodes().isEmpty()
        }
        composeRule.onNodeWithText(FakeBangentServer.ARCHIVED_SECONDARY_SESSION_TITLE).assertIsDisplayed()
        val remainingCount = composeRule.onNodeWithTag(SESSIONS_ARCHIVED_COUNT_TAG, useUnmergedTree = true)
            .fetchSemanticsNode()
            .config[SemanticsProperties.Text]
            .joinToString("") { it.text }
        assertTrue("Expected archived count to drop to 1 after list restore, got: $remainingCount", remainingCount == "1")

        composeRule.onNodeWithText(FakeBangentServer.ARCHIVED_SESSION_TITLE).performClick()
        composeRule.waitUntilText("This chat is archived")
        composeRule.onNodeWithTag(CHAT_ARCHIVED_RESTORE_TAG).assertIsDisplayed()
        composeRule.waitForIdle()
        captureDeviceScreenshot("14_chat_archived_banner")

        composeRule.onNodeWithTag(CHAT_ARCHIVED_RESTORE_TAG).performClick()
        composeRule.waitUntilTextGone("This chat is archived")
        composeRule.onNodeWithContentDescription("Back").performClick()
        composeRule.waitUntilText(FakeBangentServer.PRIMARY_SESSION_TITLE)
        composeRule.waitUntil(timeoutMillis = 15_000L) {
            composeRule.onAllNodes(hasTestTag(SESSIONS_ARCHIVED_TOGGLE_TAG)).fetchSemanticsNodes().isEmpty()
        }
        composeRule.onNodeWithText(FakeBangentServer.ARCHIVED_SESSION_TITLE).assertIsDisplayed()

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

        // 6. Settings: English/Light -> three-service diagnostics -> Simplified Chinese + Dark -> re-run diagnostics.
        composeRule.onNodeWithContentDescription("Back").performClick()
        composeRule.waitUntilContentDescription("Settings")
        composeRule.onNodeWithContentDescription("Settings").performClick()
        composeRule.waitUntilText("Claude Sonnet 4")
        composeRule.onNodeWithText("Settings").assertIsDisplayed()
        composeRule.waitForIdle()
        captureDeviceScreenshot("07_settings_en_light")

        composeRule.onNodeWithTag(SETTINGS_DIAGNOSTICS_RUN_TAG).performScrollTo().assertIsDisplayed().performClick()
        composeRule.waitUntilText("Remote · 7 ms")
        composeRule.onNodeWithTag("diagnostics_row_model").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("anthropic/claude-sonnet-4").assertIsDisplayed()
        assertTrue("Expected diagnostics endpoint to be called", server.diagnosticsRequestCount.get() >= 1)
        composeRule.waitForIdle()
        captureDeviceScreenshot("15_settings_diagnostics_en_light")

        composeRule.onNodeWithText("Account").performScrollTo()
        composeRule.onNodeWithText("简体中文").performScrollTo().performClick()
        composeRule.waitUntilText("设置")
        composeRule.onNodeWithText("外观").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("语言").assertIsDisplayed()
        composeRule.onNodeWithText("退出登录").assertIsDisplayed()

        composeRule.onNodeWithText("深色").performScrollTo().performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithText("简体中文").assertIsSelected()
        composeRule.onNodeWithText("深色").assertIsSelected()
        captureDeviceScreenshot("08_settings_zh_dark")

        composeRule.onNodeWithTag(SETTINGS_DIAGNOSTICS_RUN_TAG).performScrollTo().assertIsDisplayed().performClick()
        composeRule.waitUntilText("远端模式 · 7 ms")
        composeRule.onNodeWithTag("diagnostics_row_model").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("就绪").assertIsDisplayed()
        assertTrue("Expected diagnostics endpoint re-run in Chinese/Dark", server.diagnosticsRequestCount.get() >= 2)
        composeRule.waitForIdle()
        captureDeviceScreenshot("16_settings_diagnostics_zh_dark")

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
        const val SESSIONS_ARCHIVED_TOGGLE_TAG = "sessions_archived_toggle"
        const val SESSIONS_ARCHIVED_COUNT_TAG = "sessions_archived_count"
        const val CHAT_ARCHIVED_RESTORE_TAG = "chat_archived_restore"
        const val SETTINGS_DIAGNOSTICS_RUN_TAG = "settings_diagnostics_run"
    }
}
