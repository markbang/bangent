package dev.bangent.app.ui

import android.app.Application
import android.provider.Settings
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.unit.dp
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
import dev.bangent.app.ui.chat.ChatActions
import dev.bangent.app.ui.chat.ChatScreen
import dev.bangent.app.ui.chat.ChatUiState
import dev.bangent.app.ui.chat.ModelPickerSheet
import dev.bangent.app.ui.components.BrandMark
import dev.bangent.app.ui.components.DotLattice
import dev.bangent.app.ui.components.Field
import dev.bangent.app.ui.components.IconAction
import dev.bangent.app.ui.components.PrimaryButton
import dev.bangent.app.ui.components.QuietButton
import dev.bangent.app.ui.components.SecondaryButton
import dev.bangent.app.ui.components.Segmented
import dev.bangent.app.ui.components.animationsEnabled
import dev.bangent.app.ui.theme.DarkTokens
import dev.bangent.app.ui.theme.LightTokens
import dev.bangent.app.ui.theme.toColorScheme
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], application = Application::class, qualifiers = DeviceQualifiers.EN_LIGHT_412)
class MotionAndTouchTargetUiTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val json = AppPreferences.json

    @Test
    fun motionPressScale_advancesDeterministicallyUnderTouchAndReleasesCleanly() {
        composeRule.mainClock.autoAdvance = false
        var clicks = 0

        composeRule.setContent {
            BangentPreviewSurface(darkTheme = false) {
                Column(Modifier.padding(24.dp)) {
                    PrimaryButton(
                        text = "Confirm action",
                        onClick = { clicks++ },
                    )
                }
            }
        }

        composeRule.mainClock.advanceTimeBy(16)
        val button = composeRule.onNodeWithText("Confirm action")
        button.assertIsDisplayed().assertMinTouchHeight()

        button.performTouchInput { down(center) }
        composeRule.runOnUiThread { Snapshot.sendApplyNotifications() }
        composeRule.mainClock.advanceTimeBy(16)
        composeRule.mainClock.advanceTimeBy(48)
        composeRule.mainClock.advanceTimeBy(120)
        button.assertIsDisplayed()

        button.performTouchInput { up() }
        composeRule.runOnUiThread { Snapshot.sendApplyNotifications() }
        composeRule.mainClock.advanceTimeBy(64)
        composeRule.mainClock.advanceTimeBy(250)

        assertEquals(1, clicks)
        button.assertIsDisplayed()
    }

    @Test
    fun arrivalsAndReveal_advanceDeterministicallyWithoutCrash() {
        composeRule.mainClock.autoAdvance = false
        val initialView = json.decodeFromString(
            ViewDto.serializer(),
            """
            {
              "host": {"status": "running"},
              "messages": [
                {"role": "compactionSummary", "summary": "Earlier turns summarized for context preservation."},
                {"role": "user", "content": "Confirm spring arrivals and reveal motion."}
              ]
            }
            """.trimIndent(),
        )
        val updatedView = json.decodeFromString(
            ViewDto.serializer(),
            """
            {
              "host": {"status": "running"},
              "messages": [
                {"role": "compactionSummary", "summary": "Earlier turns summarized for context preservation."},
                {"role": "user", "content": "Confirm spring arrivals and reveal motion."},
                {"role": "assistant", "content": [{"type": "text", "text": "Arrived cleanly with spring settle."}]}
              ]
            }
            """.trimIndent(),
        )
        var state by mutableStateOf(
            ChatUiState(
                loading = false,
                view = initialView,
                title = "Motion check",
                project = "bangent",
            ),
        )

        composeRule.setContent {
            BangentPreviewSurface(darkTheme = false) {
                ChatScreen(
                    state = state,
                    actions = NoOpChatActions,
                    onBack = {},
                    onOpen = {},
                    onFiles = {},
                )
            }
        }

        composeRule.mainClock.advanceTimeBy(32)
        composeRule.onNodeWithText("Earlier messages compacted").assertIsDisplayed()

        // Append a new reply to exercise Arrivals + Modifier.rise(Motion.spatial()).
        composeRule.runOnUiThread {
            state = state.copy(view = updatedView)
            Snapshot.sendApplyNotifications()
        }
        composeRule.mainClock.advanceTimeBy(16)
        composeRule.mainClock.advanceTimeBy(80)
        composeRule.mainClock.advanceTimeBy(180)
        composeRule.mainClock.advanceTimeBy(300)
        composeRule.onNodeWithText("Arrived cleanly with spring settle.").assertIsDisplayed()

        // Toggle Folded -> Reveal(Motion.size() + Motion.base()) and chevron(Motion.fast()).
        composeRule.onNodeWithContentDescription("Show more").performClick()
        composeRule.runOnUiThread { Snapshot.sendApplyNotifications() }
        composeRule.mainClock.advanceTimeBy(16)
        composeRule.mainClock.advanceTimeBy(90)
        composeRule.mainClock.advanceTimeBy(500)
        composeRule.onNodeWithText("Earlier turns summarized for context preservation.").assertIsDisplayed()
        composeRule.onNodeWithContentDescription("Show less").assertIsDisplayed()

        composeRule.mainClock.autoAdvance = true
        composeRule.onRoot().captureRoboImage(previewFile("motion_reveal_settled_light_en_412"))

        // Collapse again under manual clock control.
        composeRule.mainClock.autoAdvance = false
        composeRule.onNodeWithContentDescription("Show less").performClick()
        composeRule.runOnUiThread { Snapshot.sendApplyNotifications() }
        composeRule.mainClock.advanceTimeBy(16)
        composeRule.mainClock.advanceTimeBy(120)
        composeRule.mainClock.advanceTimeBy(500)
        composeRule.onNodeWithContentDescription("Show more").assertIsDisplayed()
        composeRule.onNodeWithText("Earlier turns summarized for context preservation.").assertDoesNotExist()
    }

    @Test
    fun coreInteractiveControls_meet44dpTouchTargetFloor() {
        composeRule.setContent {
            BangentPreviewSurface(darkTheme = false) {
                Column(
                    modifier = Modifier.padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    PrimaryButton(text = "Primary", onClick = {})
                    SecondaryButton(text = "Secondary", onClick = {})
                    QuietButton(text = "Quiet", onClick = {})
                    IconAction(icon = Icons.Outlined.Settings, label = "Settings icon", onClick = {})
                    Field(value = "", onValueChange = {}, label = "Input", placeholder = "Type here")
                }
            }
        }

        composeRule.onNodeWithText("Primary").assertMinTouchHeight()
        composeRule.onNodeWithText("Secondary").assertMinTouchHeight()
        composeRule.onNodeWithText("Quiet").assertMinTouchHeight()
        composeRule.onNodeWithContentDescription("Settings icon").assertMinTouchTarget()
        composeRule.onNode(hasSetTextAction()).assertMinTouchHeight()
        composeRule.onNodeWithText("Type here").assertIsDisplayed()
    }

    @Test
    fun segmented_meets44dpTouchFloorAndAnimatesSpringThumb() {
        composeRule.mainClock.autoAdvance = false
        var selected by mutableStateOf("System")

        composeRule.setContent {
            BangentPreviewSurface(darkTheme = false) {
                Column(Modifier.padding(16.dp)) {
                    Segmented(
                        options = listOf("System", "Light", "Dark"),
                        selected = selected,
                        onSelect = { selected = it },
                        label = { it },
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }
        }

        composeRule.mainClock.advanceTimeBy(16)
        composeRule.onNodeWithText("System").assertIsDisplayed().assertMinTouchHeight()
        composeRule.onNodeWithText("Light").assertIsDisplayed().assertMinTouchHeight()
        composeRule.onNodeWithText("Dark").assertIsDisplayed().assertMinTouchHeight()

        composeRule.onNodeWithText("Dark").performClick()
        composeRule.runOnUiThread { Snapshot.sendApplyNotifications() }
        composeRule.mainClock.advanceTimeBy(16)
        composeRule.mainClock.advanceTimeBy(90)
        composeRule.mainClock.advanceTimeBy(400)
        assertEquals("Dark", selected)
        composeRule.onNodeWithText("Dark").assertIsDisplayed()
    }

    @Test
    fun modelPicker_thinkingLevelsAndRowsMeet44dpTouchFloor() {
        var chosenModel: Pair<String, String>? = null
        var chosenThinking: String? = null
        val state = ChatUiState(
            loading = false,
            choices = ChoicesDto(
                models = listOf(
                    ModelDto(
                        provider = "anthropic",
                        id = "claude-sonnet-4",
                        name = "Claude Sonnet 4",
                        contextWindow = 200_000,
                        thinkingLevels = listOf("off", "low", "medium", "high"),
                        thinkingLevel = "medium",
                    ),
                    ModelDto(
                        provider = "openai",
                        id = "gpt-5",
                        name = "GPT-5",
                        contextWindow = 128_000,
                    ),
                ),
            ),
        )

        composeRule.setContent {
            BangentPreviewSurface(darkTheme = false) {
                ModelPickerSheet(
                    state = state,
                    onSelectModel = { provider, id -> chosenModel = provider to id },
                    onSelectThinking = { chosenThinking = it },
                    onDismiss = {},
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithText("Claude Sonnet 4").assertIsDisplayed().assertMinTouchHeight()
        composeRule.onNodeWithText("GPT-5").assertIsDisplayed().assertMinTouchHeight()
        listOf("off", "low", "medium", "high").forEach { level ->
            composeRule.onNodeWithText(level).assertIsDisplayed().assertMinTouchTarget()
        }

        composeRule.onNodeWithText("high").performClick()
        assertEquals("high", chosenThinking)

        composeRule.onNodeWithText("GPT-5").performClick()
        assertEquals("openai" to "gpt-5", chosenModel)
    }

    @Test
    fun dotLattice_respectsDisabledAnimatorDurationScale() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val previous = Settings.Global.getFloat(app.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f)
        try {
            Settings.Global.putFloat(app.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 0f)
            assertFalse(animationsEnabled(app))

            composeRule.mainClock.autoAdvance = false
            composeRule.setContent {
                BangentPreviewSurface(darkTheme = false) {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        DotLattice(size = 24.dp, label = "Static lattice")
                        BrandMark(size = 34.dp)
                    }
                }
            }
            composeRule.mainClock.advanceTimeBy(16)
            composeRule.onNodeWithContentDescription("Static lattice").assertIsDisplayed()
        } finally {
            Settings.Global.putFloat(app.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, previous)
        }
        assertTrue(animationsEnabled(app))
    }

    @Test
    fun themeTokens_alignWithDesignManifestScrimAndSemanticColors() {
        assertEquals(Color(0xFF113264), LightTokens.irisPressed)
        assertEquals(Color(0xFFC2E6FF), DarkTokens.irisPressed)
        assertEquals(Color(0xFF70B8FF), LightTokens.termCaret)
        assertEquals(Color(0xFF70B8FF), DarkTokens.termCaret)
        assertEquals(Color(0x66000000), LightTokens.scrim)
        assertEquals(Color(0xA3000000), DarkTokens.scrim)
        assertEquals(LightTokens.scrim, LightTokens.toColorScheme().scrim)
        assertEquals(DarkTokens.scrim, DarkTokens.toColorScheme().scrim)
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
}
