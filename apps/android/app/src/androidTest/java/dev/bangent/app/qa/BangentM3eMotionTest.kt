package dev.bangent.app.qa

import android.os.SystemClock
import android.util.Log
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import dev.bangent.app.MainActivity
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.rules.RuleChain
import org.junit.runner.RunWith

/**
 * Layer 2 M3E motion showcase & verification test (runs with animations enabled).
 *
 * Designed to run under `adb shell screenrecord` so reviewers and CI can inspect:
 * - PrimaryButton / RoundAction spring press-scale rebound (`Motion.press`)
 * - Bounded `DotLattice` breathing indicator during connect and send
 * - `AnimatedContent` & `NavHost` spatial transitions (`Motion.spatial`)
 * - `Segmented` spring-sliding thumb across Appearance and Language
 * - `ModalBottomSheet` default model picker open/select/dismiss
 * - `DisclosureRow` chevron rotation & `Reveal` expand/collapse (`Motion.size`)
 */
@RunWith(AndroidJUnit4::class)
class BangentM3eMotionTest {
    private lateinit var server: FakeBangentServer

    private val harnessRule = object : ExternalResource() {
        override fun before() {
            resetAppState()
            server = FakeBangentServer(
                healthDelayMs = 650L,
                promptDelayMs = 650L,
            ).start()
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
    fun m3eMotionShowcase_springsNavigationSheetsRevealAndDotLattice() {
        assertTrue(
            "Expected emulator animations to be enabled (animator_duration_scale > 0) for M3E motion test",
            isDeviceAnimationsEnabled(),
        )

        // 1. ConnectScreen: PrimaryButton spring pressScale + bounded DotLattice + Auth AnimatedContent.
        composeRule.waitUntilText("Your agent, your server")
        composeRule.onNode(hasSetTextAction()).performTextInput(server.origin)
        composeRule.waitForIdle()
        SystemClock.sleep(300L)

        val connectButton = composeRule.onNodeWithText("Connect").assertIsEnabled()
        connectButton.performTouchInput { down(center) }
        SystemClock.sleep(220L)
        connectButton.performTouchInput { up() }

        // 2. LoginScreen -> SessionsScreen spatial transition.
        composeRule.waitUntilText("Welcome back")
        SystemClock.sleep(300L)
        composeRule.onAllNodes(hasSetTextAction())[0].performTextInput(FakeBangentServer.OWNER_EMAIL)
        composeRule.onAllNodes(hasSetTextAction())[1].performTextInput(FakeBangentServer.OWNER_PASSWORD)
        composeRule.onNodeWithText("Sign in").assertIsEnabled().performClick()

        composeRule.waitUntilText(FakeBangentServer.PRIMARY_SESSION_TITLE)
        SystemClock.sleep(400L)

        // 3. Sessions -> Settings (NavHost M3E spatial transition).
        val settingsTab = composeRule.tab("Settings")
        settingsTab.performTouchInput { down(center) }
        SystemClock.sleep(180L)
        settingsTab.performTouchInput { up() }
        composeRule.waitUntilText("Claude Sonnet 4")
        SystemClock.sleep(350L)

        // 4. Segmented spring-sliding thumb: Appearance & Language.
        composeRule.onNodeWithText("Dark").performScrollTo().performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithText("Dark").assertIsSelected()
        SystemClock.sleep(450L)

        composeRule.onNodeWithText("Light").performScrollTo().performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithText("Light").assertIsSelected()
        SystemClock.sleep(350L)

        composeRule.onNodeWithText("简体中文").performScrollTo().performClick()
        composeRule.waitUntilText("设置")
        composeRule.onNodeWithText("简体中文").assertIsSelected()
        SystemClock.sleep(450L)

        composeRule.onNodeWithText("English").performScrollTo().performClick()
        composeRule.waitUntilText("Settings")
        composeRule.onNodeWithText("English").assertIsSelected()
        SystemClock.sleep(350L)

        // 5. ModalBottomSheet: default model picker open -> select -> dismiss.
        composeRule.onNodeWithText("Claude Sonnet 4").performScrollTo().performClick()
        composeRule.waitUntilText("GPT-5")
        composeRule.onNodeWithText("GPT-5").assertIsDisplayed()
        SystemClock.sleep(450L)

        composeRule.onNodeWithText("GPT-5").performClick()
        composeRule.waitUntil(timeoutMillis = 15_000L) {
            composeRule.onAllNodes(hasText("Claude Sonnet 4")).fetchSemanticsNodes().isEmpty() &&
                composeRule.onAllNodes(hasText("GPT-5")).fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithText("GPT-5").assertIsDisplayed()
        SystemClock.sleep(350L)

        // 6. Settings -> Sessions -> Chat (NavHost pop + push spatial transitions).
        composeRule.tab("Chats").performClick()
        composeRule.waitUntilText(FakeBangentServer.PRIMARY_SESSION_TITLE)
        SystemClock.sleep(350L)

        composeRule.onNodeWithText(FakeBangentServer.PRIMARY_SESSION_TITLE).performClick()
        composeRule.waitUntilText("nextReconnectDelayMs", substring = true)
        SystemClock.sleep(350L)

        // 7. Chat DisclosureRow chevron rotation + M3E Reveal expand/collapse.
        composeRule.onNodeWithContentDescription("Show more").performClick()
        composeRule.waitUntilText("edit apps/android/app/src/main/java/dev/bangent/app/ui/chat/SessionSync.kt")
        SystemClock.sleep(350L)

        composeRule.onNodeWithText("edit apps/android/app/src/main/java/dev/bangent/app/ui/chat/SessionSync.kt")
            .performClick()
        composeRule.waitUntilText("+private const val INITIAL_RETRY_MS = 1000L", substring = true)
        SystemClock.sleep(450L)

        composeRule.onNodeWithContentDescription("Show less").performClick()
        composeRule.waitForIdle()
        SystemClock.sleep(350L)

        // 7b. Saved-history M3E search, exact repeated match, and return to the same reading position.
        val draft = "验证 M3E 弹簧按压与回复入场动效"
        val liveTop = composeRule.prepareLiveReading(composeRule.activity, draft)
        assertTrue("Opening the live snapshot reads at most the page above it", server.historyRequests.size <= 1)
        composeRule.selectOlderRepeatedMatch(server, recording = true)
        composeRule.backFromSavedHistory(composeRule.activity)
        composeRule.assertLiveReading(draft, liveTop)
        Log.i(HISTORY_QA_LOG, "history-returned")
        SystemClock.sleep(1_000L)

        // 8. Composer RoundAction sends the preserved draft and displays the live reply.
        val sendButton = composeRule.onNodeWithContentDescription("Send").assertIsEnabled()
        sendButton.performTouchInput { down(center) }
        SystemClock.sleep(180L)
        sendButton.performTouchInput { up() }

        hideSoftKeyboard(composeRule.activity)
        waitUntilImeHidden(composeRule.activity)
        composeRule.waitUntilText(FakeBangentServer.DEFAULT_REPLY, substring = true)
        assertTrue("Expected the preserved draft to be sent", server.sentPrompts.contains(draft))
        composeRule.waitForIdle()
        composeRule.onNodeWithText(FakeBangentServer.DEFAULT_REPLY, substring = true).assertIsDisplayed()
        SystemClock.sleep(450L)
        assertTrue(
            "Expected no Reconnecting banner after M3E SSE reply",
            composeRule.onAllNodes(hasText("Reconnecting", substring = true)).fetchSemanticsNodes().isEmpty(),
        )
    }
}
