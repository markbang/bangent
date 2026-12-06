package dev.bangent.app.qa

import android.view.KeyEvent
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.assertWidthIsAtLeast
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToKey
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import dev.bangent.app.MainActivity
import org.junit.Assert.assertEquals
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
    private val compose = createAndroidComposeRule<MainActivity>()

    @get:Rule
    val rules: RuleChain = RuleChain.outerRule(harness).around(compose)

    @Test
    fun tabSwitchAndSystemBackKeepTheFilteredListAtItsPosition() {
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

        val chats = compose.tab("Chats").assertIsSelected().assertWidthIsAtLeast(48.dp).assertHeightIsAtLeast(48.dp)
        val settings = compose.tab("Settings").assertWidthIsAtLeast(48.dp).assertHeightIsAtLeast(48.dp)
        compose.onAllNodes(navigationTab).assertCountEquals(2)
        compose.onNodeWithContentDescription("Settings").assertDoesNotExist()
        compose.onNodeWithText("All projects").performClick()
        compose.waitUntilText("bangent")
        compose.onNodeWithText("bangent").performClick()
        compose.onNode(hasSetTextAction()).performTextInput("SessionSync")
        hideSoftKeyboard(compose.activity)
        waitUntilImeHidden(compose.activity)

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

    private fun back() {
        InstrumentationRegistry.getInstrumentation().sendKeyDownUpSync(KeyEvent.KEYCODE_BACK)
        compose.waitForIdle()
    }
}
