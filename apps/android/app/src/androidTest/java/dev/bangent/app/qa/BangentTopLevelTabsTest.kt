package dev.bangent.app.qa

import android.os.Build
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.provider.Settings
import android.util.Log
import android.view.KeyEvent
import androidx.compose.ui.InternalComposeUiApi
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.WindowRecomposerFactory
import androidx.compose.ui.platform.WindowRecomposerPolicy
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.assertWidthIsAtLeast
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDisplayed
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToKey
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.unit.dp
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import dev.bangent.app.MainActivity
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.rules.RuleChain
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class BangentTopLevelTabsTest {
    private lateinit var server: FakeBangentServer
    private val harness = object : ExternalResource() {
        override fun before() {
            resetAppState()
            server = FakeBangentServer(extraSessions = 24).start()
        }

        override fun after() {
            if (::server.isInitialized) server.close()
        }
    }
    private val compose = createEmptyComposeRule()
    private lateinit var activity: MainActivity
    private var productionMotion: MotionDurationScale? = null
    private val launch = object : ExternalResource() {
        private lateinit var scenario: ActivityScenario<MainActivity>

        @OptIn(InternalComposeUiApi::class)
        override fun before() {
            val start = {
                ActivityScenario.launch(MainActivity::class.java).also { it.onActivity { activity = it } }
            }
            scenario = if (InstrumentationRegistry.getArguments().containsKey("tabsMotionScale")) {
                // The recording must see real frames and the system duration scale, not the Compose test clock.
                val factory = WindowRecomposerFactory { view ->
                    WindowRecomposerFactory.LifecycleAware.createRecomposer(view).also {
                        productionMotion = it.effectCoroutineContext[MotionDurationScale]
                    }
                }
                WindowRecomposerPolicy.withFactory(factory, start)
            } else {
                start()
            }
        }

        override fun after() {
            scenario.close()
        }
    }

    @get:Rule
    val rules: RuleChain = RuleChain.outerRule(harness).around(compose).around(launch)

    @Test
    fun tabSwitchAndSystemBackKeepTheFilteredListAtItsPosition() {
        signIn()

        val chats = compose.tab("Chats").assertIsSelected().assertWidthIsAtLeast(48.dp).assertHeightIsAtLeast(48.dp)
        val settings = compose.tab("Settings").assertWidthIsAtLeast(48.dp).assertHeightIsAtLeast(48.dp)
        compose.onAllNodes(navigationTab).assertCountEquals(2)
        compose.onNodeWithContentDescription("Settings").assertDoesNotExist()
        compose.onNodeWithText("All projects").performClick()
        compose.waitUntilText("bangent")
        compose.onNodeWithText("bangent").performClick()
        compose.onNode(hasSetTextAction()).performTextInput("SessionSync")
        hideSoftKeyboard(activity)
        waitUntilImeHidden(activity)

        val list = compose.onNodeWithTag("sessions_list")
        val chat = compose.onNodeWithText(FakeBangentServer.PRIMARY_SESSION_TITLE)
        list.performScrollToKey(FakeBangentServer.PRIMARY_SESSION_ID)
        fun chatOffset() = chat.assertIsDisplayed().fetchSemanticsNode().positionInRoot.y -
            list.fetchSemanticsNode().positionInRoot.y
        val offset = chatOffset()
        fun assertListRestored() {
            chats.assertIsSelected()
            compose.onNodeWithText("SessionSync").assertIsDisplayed()
            compose.onNodeWithText("bangent").assertIsDisplayed()
            assertEquals(offset, chatOffset(), 2f)
        }

        settings.performClick().assertIsSelected()
        compose.onNodeWithText("Sign out").assertIsDisplayed()
        compose.onNodeWithContentDescription("Back").assertDoesNotExist()
        chats.performClick()
        assertListRestored()

        settings.performClick().performClick().performClick()
        back()
        assertListRestored()
        chats.performClick().performClick()
        assertListRestored()

        chat.performClick()
        compose.waitUntilText("nextReconnectDelayMs", substring = true)
        compose.onAllNodes(navigationTab).assertCountEquals(0)
        compose.onNodeWithContentDescription("Open files").performClick()
        compose.waitUntilText("README.md")
        compose.onAllNodes(navigationTab).assertCountEquals(0)
        back()
        compose.waitUntilTextGone("README.md")
        back()
        assertListRestored()

        compose.onNodeWithContentDescription("Usage").performClick()
        compose.waitUntilText("Last 12 months")
        compose.onAllNodes(navigationTab).assertCountEquals(0)
        back()
        assertListRestored()
    }

    @Test
    fun deviceGestureImeAndLocalizedBars() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val scale = requireNotNull(InstrumentationRegistry.getArguments().getString("tabsMotionScale")).toFloat()
        assertEquals("This device journey requires API 35", 35, Build.VERSION.SDK_INT)
        assertEquals("Expected Android gestural navigation mode", "2", shell("cmd overlay lookup android android:integer/config_navBarInteractionMode"))
        val resolver = instrumentation.targetContext.contentResolver
        val scales = listOf(Settings.Global.WINDOW_ANIMATION_SCALE, Settings.Global.TRANSITION_ANIMATION_SCALE, Settings.Global.ANIMATOR_DURATION_SCALE)
            .associateWith { Settings.Global.getFloat(resolver, it, -1f) }
        for ((name, actual) in scales) assertEquals(name, scale, actual, 0f)
        val animated = isDeviceAnimationsEnabled()
        assertEquals("App process animator state disagrees with device scale", scale > 0f, animated)

        signIn()
        val composeScale = compose.runOnUiThread { checkNotNull(productionMotion).scaleFactor }
        assertEquals("The production Compose window must honor the animation scale", scale, composeScale, 0f)
        Log.i(TABS_QA_LOG, "api=35 navMode=gestural $scales animatorsEnabled=$animated composeMotionDurationScale=$composeScale")
        fun shot(name: String) {
            if (animated) captureDeviceScreenshot("tabs-$name")
        }

        val chats = compose.tab("Chats").assertIsSelected()
        val settings = compose.tab("Settings")
        waitUntilImeHidden(activity)
        assertTabSafeArea("EN Light Chats", chats, settings)
        shot("en-light-chats")

        val search = compose.onNode(hasSetTextAction()).assertIsDisplayed()
        tap(search)
        compose.waitUntil(timeoutMillis = 6_000L) { imeInsetBottomPx(activity) > 0 }
        search.performTextInput("SessionSync")
        awaitRenderedFrames(settleMs = 350L)
        assertTabSafeArea("Chats search IME", chats, settings, imeVisible = true)
        shot("search-ime")
        tap(settings)
        assertSettingsAndNoIme(settings)
        shot("en-light-settings")
        tap(chats)
        compose.waitUntilTextGone("Claude Sonnet 4", timeoutMs = 3_000L)
        chats.assertIsSelected()

        val list = compose.onNodeWithTag("sessions_list")
        list.performScrollToKey("s-extra-8")
        list.performTouchInput {
            val travel = Offset(0f, 24.dp.toPx())
            down(center + travel)
            moveTo(center - travel, delayMillis = 300L)
            advanceEventTime(160L)
            up()
        }
        val anchorTitle = "SessionSync notes 11"
        val row = compose.onNodeWithText(anchorTitle)
        fun rowOffset() = row.assertIsDisplayed().fetchSemanticsNode().positionInRoot.y - list.fetchSemanticsNode().positionInRoot.y
        fun assertRestored(route: String, offset: Float) {
            compose.waitUntilTextGone("Claude Sonnet 4", timeoutMs = 3_000L)
            chats.assertIsSelected()
            search.assertIsDisplayed()
            compose.onNodeWithText("SessionSync").assertIsDisplayed()
            val actual = rowOffset()
            assertEquals("$route: $anchorTitle relative to list (px)", offset, actual, 2f)
            Log.i(TABS_QA_LOG, "$route anchor='$anchorTitle' query=SessionSync offsetBeforePx=$offset offsetAfterPx=$actual")
        }
        assertFalse("Test fixture was not scrolled away from the first search result", compose.onNodeWithText("SessionSync notes 1").isDisplayed())
        val offset = rowOffset()
        assertTrue("Anchor must be inside the viewport, not at its top: $offset", offset > 0f)
        shot("scroll-before")
        tap(settings)
        assertSettingsAndNoIme(settings)
        tap(chats)
        assertRestored("chats-tab-return", offset)

        // These short holds separate stable states in both A/B clips, with no Compose polling during the holds.
        Log.i(TABS_QA_LOG, "motion-start")
        SystemClock.sleep(450L)
        Log.i(TABS_QA_LOG, "settings-tap")
        tap(settings)
        SystemClock.sleep(550L)
        assertSettingsAndNoIme(settings)
        edgeBack()
        SystemClock.sleep(550L)
        assertRestored("edge-return", offset)
        Log.i(TABS_QA_LOG, "motion-end")
        shot("scroll-after-edge")

        list.performScrollToKey(FakeBangentServer.PRIMARY_SESSION_ID)
        tap(compose.onNodeWithText(FakeBangentServer.PRIMARY_SESSION_TITLE))
        compose.waitUntilText("nextReconnectDelayMs", substring = true)
        compose.onAllNodes(navigationTab).assertCountEquals(0)
        compose.onNodeWithContentDescription("Message Bangent…").assertIsDisplayed()
        shot("detail-no-tab")
        edgeBack()
        compose.waitUntilNode(navigationTab and hasText("Chats"), timeoutMs = 3_000L)
        chats.assertIsSelected()

        tap(settings)
        assertSettingsAndNoIme(settings)
        compose.onNodeWithText("Dark").performScrollTo().performClick().assertIsSelected()
        compose.onNodeWithText("简体中文").performScrollTo().performClick().assertIsSelected()
        compose.waitUntilNode(navigationTab and hasText("设置"), timeoutMs = 3_000L)
        val chineseChats = compose.tab("对话")
        val chineseSettings = compose.tab("设置").assertIsSelected()
        assertTabSafeArea("ZH Dark Settings", chineseChats, chineseSettings)
        shot("zh-dark-settings")
        tap(chineseChats)
        compose.waitUntilContentDescription("用量", timeoutMs = 3_000L)
        chineseChats.assertIsSelected()
        assertTabSafeArea("ZH Dark Chats", chineseChats, chineseSettings)
        shot("zh-dark-chats")
    }

    private fun signIn() {
        compose.waitUntilText("Your agent, your server")
        compose.onAllNodes(navigationTab).assertCountEquals(0)
        compose.onNode(hasSetTextAction()).performTextInput(server.origin)
        compose.onNodeWithText("Connect").performClick()
        compose.waitUntilText("Welcome back")
        compose.waitUntilTextGone("Your agent, your server")
        compose.onAllNodes(navigationTab).assertCountEquals(0)
        compose.onAllNodes(hasSetTextAction())[0].performTextInput(FakeBangentServer.OWNER_EMAIL)
        compose.onAllNodes(hasSetTextAction())[1].performTextInput(FakeBangentServer.OWNER_PASSWORD)
        compose.onNodeWithText("Sign in").performClick()
        compose.waitUntilText("SessionSync notes 1")
    }

    private fun assertSettingsAndNoIme(settings: SemanticsNodeInteraction) {
        compose.waitUntilText("Claude Sonnet 4", timeoutMs = 3_000L)
        settings.assertIsSelected()
        compose.onNodeWithText("Claude Sonnet 4").assertIsDisplayed()
        waitUntilImeHidden(activity)
        val ime = imeInsetBottomPx(activity)
        assertEquals("Settings should not keep the Chats IME open", 0, ime)
        Log.i(TABS_QA_LOG, "settings-visible imeBottomPx=$ime")
    }

    private fun assertTabSafeArea(label: String, first: SemanticsNodeInteraction, second: SemanticsNodeInteraction, imeVisible: Boolean = false) {
        val (height, navBottom) = compose.runOnUiThread {
            val decor = activity.window.decorView
            val insets = checkNotNull(ViewCompat.getRootWindowInsets(decor))
            decor.height to insets.getInsetsIgnoringVisibility(WindowInsetsCompat.Type.navigationBars()).bottom
        }
        val imeBottom = imeInsetBottomPx(activity)
        assertEquals("$label: unexpected IME inset $imeBottom", imeVisible, imeBottom > 0)
        assertTrue("$label: system nav bar inset is missing", navBottom > 0)
        val safeBottom = height - maxOf(navBottom, imeBottom)
        val tabBottoms = listOf(first, second).map {
            it.assertIsDisplayed().assertWidthIsAtLeast(48.dp).assertHeightIsAtLeast(48.dp)
                .fetchSemanticsNode().boundsInWindow.bottom
        }
        Log.i(TABS_QA_LOG, "$label tabBottomPx=$tabBottoms safeBottomPx=$safeBottom imeBottomPx=$imeBottom navBottomPx=$navBottom")
        assertTrue("$label: tab bounds $tabBottoms overlap the system nav bar or IME at $safeBottom px", tabBottoms.all { it <= safeBottom + 2f })
    }

    private fun tap(node: SemanticsNodeInteraction) {
        val center = node.assertIsDisplayed().fetchSemanticsNode().boundsInWindow.center
        val decor = activity.window.decorView
        val (dx, dy) = compose.runOnUiThread {
            val screen = IntArray(2).also(decor::getLocationOnScreen)
            val window = IntArray(2).also(decor::getLocationInWindow)
            (screen[0] - window[0]) to (screen[1] - window[1])
        }
        val output = shell("input touchscreen tap ${center.x.toInt() + dx} ${center.y.toInt() + dy}")
        assertTrue("Android touchscreen tap failed: $output", output.isEmpty())
    }

    private fun edgeBack() {
        val decor = activity.window.decorView
        val (width, height, leftGestureInset) = compose.runOnUiThread {
            val insets = checkNotNull(ViewCompat.getRootWindowInsets(decor))
            val location = IntArray(2).also(decor::getLocationOnScreen)
            assertEquals("Left edge must be the display edge", 0, location[0])
            Triple(decor.width, location[1] + decor.height / 2, insets.getInsets(WindowInsetsCompat.Type.systemGestures()).left)
        }
        assertTrue("No active left system gesture inset: $leftGestureInset px", leftGestureInset > 1)
        val command = "input touchscreen swipe 1 $height ${width / 3} $height 380"
        Log.i(TABS_QA_LOG, "edge-swipe command='$command' leftGestureInsetPx=$leftGestureInset")
        val output = shell(command)
        assertTrue("Android edge swipe failed: $output", output.isEmpty())
    }

    private fun shell(command: String): String = ParcelFileDescriptor.AutoCloseInputStream(
        InstrumentationRegistry.getInstrumentation().uiAutomation.executeShellCommand("sh -c '$command 2>&1'"),
    ).bufferedReader().use { it.readText().trim() }

    private fun back() {
        InstrumentationRegistry.getInstrumentation().sendKeyDownUpSync(KeyEvent.KEYCODE_BACK)
        compose.waitForIdle()
    }
}

private const val TABS_QA_LOG = "BangentTabsQa"
