package dev.bangent.app.ui.chat

import android.app.Application
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performImeAction
import androidx.compose.ui.test.performTextClearance
import androidx.compose.ui.test.performTextInput
import androidx.test.core.app.ApplicationProvider
import com.github.takahirom.roborazzi.captureRoboImage
import dev.bangent.app.data.AppPreferences
import dev.bangent.app.data.BuiltinCommand
import dev.bangent.app.data.ChoicesDto
import dev.bangent.app.data.CommandDto
import dev.bangent.app.data.ContextUsageDto
import dev.bangent.app.data.ModelDto
import dev.bangent.app.data.PickedFile
import dev.bangent.app.data.StatsDto
import dev.bangent.app.data.ToolOutput
import dev.bangent.app.data.TraceRange
import dev.bangent.app.data.ViewDto
import dev.bangent.app.ui.BangentPreviewSurface
import dev.bangent.app.ui.DeviceQualifiers
import dev.bangent.app.ui.assertMinTouchHeight
import dev.bangent.app.ui.assertMinTouchTarget
import dev.bangent.app.ui.previewFile
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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
class ChatScreenUiTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val json = AppPreferences.json

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_412)
    fun chatScreen_codeBlockAndDeferredTraceAndDiffExpansion_lightEn412() {
        val actions = FakeChatActions()
        val deferredTraceContent = json.parseToJsonElement(
            """
            [
              {"type":"thinking","contentIndex":0,"thinking":"Inspecting fixed retry delay in SessionSync.kt."},
              {"type":"toolCall","contentIndex":1,"id":"call-edit-1","name":"edit","arguments":{"path":"apps/android/app/src/main/java/dev/bangent/app/ui/chat/SessionSync.kt"}}
            ]
            """.trimIndent(),
        ).jsonArray.map { it.jsonObject }
        actions.tracePayload = mapOf(21L to deferredTraceContent)
        actions.toolOutputs["call-edit-1"] = ToolOutput(
            text = "Updated retry backoff",
            diff = """
                --- a/SessionSync.kt
                +++ b/SessionSync.kt
                @@ -28,2 +28,4 @@
                -private const val RETRY_MS = 1500L
                +private const val INITIAL_RETRY_MS = 1000L
                +private const val MAX_RETRY_MS = 15000L
            """.trimIndent(),
        )

        val view = json.decodeFromString(
            ViewDto.serializer(),
            """
            {
              "host": {"status": "running"},
              "messages": [
                {"role": "user", "content": "Add bounded exponential backoff to SessionSync."},
                {
                  "role": "assistant",
                  "timestamp": 1000,
                  "usage": {"totalTokens": 2450, "cost": {"total": 0.0042}},
                  "content": [
                    {"type": "traceSummary", "contentIndex": 0, "endIndex": 2, "calls": ["call-edit-1"], "thoughts": 1}
                  ]
                },
                {
                  "role": "toolResult",
                  "toolCallId": "call-edit-1",
                  "toolName": "edit",
                  "isError": false,
                  "content": [],
                  "outputDeferred": true
                },
                {
                  "role": "assistant",
                  "timestamp": 2000,
                  "content": [
                    {
                      "type": "text",
                      "contentIndex": 0,
                      "text": "Updated `SessionSync.kt` to use bounded exponential backoff:\n\n```kotlin\nfun nextReconnectDelayMs(attempt: Int, initialMs: Long = 1000L, maxMs: Long = 15_000L): Long = (initialMs shl attempt.coerceAtMost(4)).coerceAtMost(maxMs)\n```"
                    }
                  ]
                }
              ],
              "turns": [{"timestamp": 1000, "durationMs": 1400}],
              "state": {"model": {"provider": "anthropic", "id": "claude-sonnet-4", "name": "Claude Sonnet 4"}, "thinkingLevel": "medium"}
            }
            """.trimIndent(),
        )

        val state = ChatUiState(
            loading = false,
            view = view,
            title = "SessionSync backoff",
            project = "bangent",
            historyBefore = "e1:20",
            traceEpoch = "e1",
            cwd = "/workspace/bangent",
            stats = StatsDto(contextUsage = ContextUsageDto(tokens = 38_000, contextWindow = 200_000, percent = 19.0)),
            choices = ChoicesDto(
                models = listOf(ModelDto(provider = "anthropic", id = "claude-sonnet-4", name = "Claude Sonnet 4")),
            ),
        )

        composeRule.setContent {
            BangentPreviewSurface(darkTheme = false) {
                ChatScreen(
                    state = state,
                    actions = actions,
                    onBack = {},
                    onOpen = {},
                    onFiles = {},
                )
            }
        }

        composeRule.onNodeWithText("SessionSync backoff").assertIsDisplayed()
        composeRule.onNodeWithText("nextReconnectDelayMs", substring = true).assertIsDisplayed()
        composeRule.onNodeWithContentDescription("Add files").assertMinTouchTarget()
        composeRule.onNodeWithContentDescription("Send").assertMinTouchTarget()
        composeRule.onNodeWithText("Claude Sonnet 4").assertMinTouchHeight()

        composeRule.onNodeWithContentDescription("Show more").performClick()
        composeRule.waitForIdle()
        assertEquals(listOf("e1" to TraceRange(21, 22)), actions.traceCalls)

        composeRule.onNodeWithText("edit apps/android/app/src/main/java/dev/bangent/app/ui/chat/SessionSync.kt")
            .assertIsDisplayed()
            .assertMinTouchHeight()
            .performClick()
        composeRule.waitForIdle()

        assertEquals(listOf("call-edit-1"), actions.toolResultCalls)
        composeRule.onNodeWithText("+private const val INITIAL_RETRY_MS = 1000L", substring = true)
            .assertIsDisplayed()

        composeRule.onRoot().captureRoboImage(previewFile("chat_diff_code_light_en_412"))
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.ZH_DARK_360)
    fun chatScreen_composerCommandsAndMentions_darkZh360() {
        val actions = FakeChatActions()
        val view = json.decodeFromString(
            ViewDto.serializer(),
            """
            {
              "host": {"status": "running"},
              "messages": [
                {"role": "user", "content": "请检查 DESIGN.md 中的触控热区与暗色 token。"},
                {
                  "role": "assistant",
                  "content": [
                    {
                      "type": "text",
                      "contentIndex": 0,
                      "text": "已核对暗色主题 paper `#111111` 与 44dp 热区规范：\n\n```kotlin\nprivate val ControlHeight = 44.dp\n```"
                    }
                  ]
                }
              ],
              "state": {"model": {"provider": "anthropic", "id": "claude-sonnet-4", "name": "Claude Sonnet 4"}}
            }
            """.trimIndent(),
        )

        var uiState by mutableStateOf(
            ChatUiState(
                loading = false,
                view = view,
                title = "暗色主题与热区核对",
                project = "bangent",
                choices = ChoicesDto(
                    models = listOf(ModelDto(provider = "anthropic", id = "claude-sonnet-4", name = "Claude Sonnet 4")),
                    commands = listOf(CommandDto(name = "review", description = "审查当前改动", source = "skill")),
                ),
                mentionFiles = listOf(
                    "DESIGN.md",
                    "docs/design/tokens.json",
                    "apps/android/app/build.gradle.kts",
                ),
            ),
        )
        actions.onDraft = { uiState = uiState.copy(draft = it) }

        composeRule.setContent {
            BangentPreviewSurface(darkTheme = true) {
                ChatScreen(
                    state = uiState,
                    actions = actions,
                    onBack = {},
                    onOpen = {},
                    onFiles = {},
                )
            }
        }

        composeRule.onNodeWithText("暗色主题与热区核对").assertIsDisplayed()
        composeRule.onNodeWithContentDescription("添加文件").assertMinTouchTarget()
        composeRule.onNodeWithContentDescription("发送").assertMinTouchTarget()

        composeRule.onNodeWithContentDescription("给 Bangent 发消息…").performTextInput("/co")
        composeRule.onNodeWithText("/compact").assertIsDisplayed().performClick()
        assertEquals(listOf(BuiltinCommand.Compact), actions.commandsRun)
        assertTrue(actions.loadChoicesCalls > 0)

        composeRule.onNodeWithContentDescription("给 Bangent 发消息…").performTextInput("参考 @DE")
        composeRule.onNodeWithText("DESIGN.md").assertIsDisplayed()
        assertTrue("DE" in actions.mentionQueries)

        composeRule.onRoot().captureRoboImage(previewFile("chat_composer_dark_zh_360"))
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_360)
    fun chatScreen_archivedBannerMenuToggleAndRestore_lightEn360() {
        val actions = FakeChatActions()
        var uiState by mutableStateOf(archivedChatState("Archived release checklist"))
        actions.onArchive = { next -> uiState = uiState.copy(archived = next) }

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

        // Archived status banner and >=44dp Restore button are displayed.
        composeRule.onNodeWithTag(CHAT_ARCHIVED_BANNER_TAG).assertIsDisplayed()
        composeRule.onNodeWithText("This chat is archived").assertIsDisplayed()
        composeRule.onNodeWithTag(CHAT_ARCHIVED_RESTORE_TAG).assertIsDisplayed().assertMinTouchHeight()
        composeRule.onRoot().captureRoboImage(previewFile("chat_archived_light_en_360"))

        // Overflow menu shows Restore (not Archive) while archived, and selecting it restores the chat.
        composeRule.onNodeWithContentDescription("More").performClick()
        composeRule.onNodeWithText("Rename").assertIsDisplayed()
        composeRule.onNodeWithText("Archive").assertDoesNotExist()
        composeRule.onAllNodesWithText("Restore").assertCountEquals(2)
        composeRule.onNode(hasText("Restore").and(hasTestTag(CHAT_ARCHIVED_RESTORE_TAG).not())).performClick()
        composeRule.waitForIdle()
        assertEquals(listOf(false), actions.archiveCalls)
        composeRule.onNodeWithTag(CHAT_ARCHIVED_BANNER_TAG).assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_360)
    fun chatScreen_archivedRestoreBannerAndMenuSwitch_en360() {
        val actions = FakeChatActions()
        var uiState by mutableStateOf(archivedChatState("Archived release checklist"))
        actions.onArchive = { next -> uiState = uiState.copy(archived = next) }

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

        composeRule.onNodeWithTag(CHAT_ARCHIVED_RESTORE_TAG).assertIsDisplayed().assertMinTouchHeight().performClick()
        composeRule.waitForIdle()
        assertEquals(listOf(false), actions.archiveCalls)
        composeRule.onNodeWithTag(CHAT_ARCHIVED_BANNER_TAG).assertDoesNotExist()

        // Overflow menu now shows Archive instead of Restore.
        composeRule.onNodeWithContentDescription("More").performClick()
        composeRule.onNodeWithText("Archive").assertIsDisplayed().performClick()
        composeRule.waitForIdle()
        assertEquals(listOf(false, true), actions.archiveCalls)
        composeRule.onNodeWithTag(CHAT_ARCHIVED_BANNER_TAG).assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_DARK_360)
    fun chatScreen_archivedBanner_darkEn360() {
        composeRule.setContent {
            BangentPreviewSurface(darkTheme = true) {
                ChatScreen(
                    state = archivedChatState("Archived release checklist"),
                    actions = FakeChatActions(),
                    onBack = {},
                    onOpen = {},
                    onFiles = {},
                )
            }
        }

        composeRule.onNodeWithTag(CHAT_ARCHIVED_BANNER_TAG).assertIsDisplayed()
        composeRule.onNodeWithText("This chat is archived").assertIsDisplayed()
        composeRule.onNodeWithTag(CHAT_ARCHIVED_RESTORE_TAG).assertIsDisplayed().assertMinTouchHeight()
        composeRule.onRoot().captureRoboImage(previewFile("chat_archived_dark_en_360"))
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.ZH_LIGHT_360)
    fun chatScreen_archivedBanner_lightZh360() {
        composeRule.setContent {
            BangentPreviewSurface(darkTheme = false) {
                ChatScreen(
                    state = archivedChatState("归档发布清单"),
                    actions = FakeChatActions(),
                    onBack = {},
                    onOpen = {},
                    onFiles = {},
                )
            }
        }

        composeRule.onNodeWithTag(CHAT_ARCHIVED_BANNER_TAG).assertIsDisplayed()
        composeRule.onNodeWithText("此对话已归档").assertIsDisplayed()
        composeRule.onNodeWithText("恢复").assertIsDisplayed().assertMinTouchHeight()
        composeRule.onRoot().captureRoboImage(previewFile("chat_archived_light_zh_360"))
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.ZH_DARK_360)
    fun chatScreen_archivedBanner_darkZh360() {
        composeRule.setContent {
            BangentPreviewSurface(darkTheme = true) {
                ChatScreen(
                    state = archivedChatState("归档发布清单"),
                    actions = FakeChatActions(),
                    onBack = {},
                    onOpen = {},
                    onFiles = {},
                )
            }
        }

        composeRule.onNodeWithTag(CHAT_ARCHIVED_BANNER_TAG).assertIsDisplayed()
        composeRule.onNodeWithText("此对话已归档").assertIsDisplayed()
        composeRule.onNodeWithText("恢复").assertIsDisplayed().assertMinTouchHeight()
        composeRule.onRoot().captureRoboImage(previewFile("chat_archived_dark_zh_360"))
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_412)
    fun chatScreen_inSessionSearch_expandsCollapsedTraceDiffSummaryAndStepsMatches() {
        val largeDiff = buildString {
            appendLine("--- a/Sync.kt")
            appendLine("+++ b/Sync.kt")
            appendLine("@@ -1,130 +1,130 @@")
            repeat(125) { idx -> appendLine(" val line$idx = $idx") }
            appendLine("+val sentinelDeepDiff = true")
        }
        val escapedDiff = largeDiff.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", "\\n")
        val view = json.decodeFromString(
            ViewDto.serializer(),
            """
            {
              "host": {"status": "ready"},
              "messages": [
                {"role": "compactionSummary", "summary": "Earlier discussion covered sentinelSummaryNote."},
                {"role": "user", "content": "Verify sentinelPrompt token in transcript."},
                {
                  "role": "assistant",
                  "timestamp": 1000,
                  "content": [
                    {"type": "toolCall", "contentIndex": 0, "id": "call-diff-1", "name": "edit", "arguments": {"path": "Sync.kt"}}
                  ]
                },
                {
                  "role": "toolResult",
                  "toolCallId": "call-diff-1",
                  "toolName": "edit",
                  "isError": false,
                  "content": [{"type": "text", "text": "Applied diff"}],
                  "details": {"diff": "$escapedDiff"}
                },
                {
                  "role": "assistant",
                  "timestamp": 2000,
                  "content": [
                    {"type": "text", "contentIndex": 0, "text": "Confirmed sentinelReply\n\n```kotlin\nval sentinelCode = 1\n```"}
                  ]
                }
              ]
            }
            """.trimIndent(),
        )
        val state = ChatUiState(
            loading = false,
            loaded = true,
            view = view,
            title = "Search & auto-expand",
            project = "bangent",
        )

        composeRule.setContent {
            BangentPreviewSurface(darkTheme = false) {
                ChatScreen(
                    state = state,
                    actions = FakeChatActions(),
                    onBack = {},
                    onOpen = {},
                    onFiles = {},
                )
            }
        }

        // Open search bar from top bar and verify >=44dp touch targets.
        composeRule.onNodeWithTag(CHAT_SEARCH_OPEN_TAG).assertIsDisplayed().assertMinTouchTarget().performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag(CHAT_SEARCH_BAR_TAG).assertIsDisplayed()
        composeRule.onNodeWithTag(CHAT_SEARCH_COUNTER_TAG).assertTextEquals("0 / 0")
        composeRule.onNodeWithTag(CHAT_SEARCH_PREV_TAG).assertMinTouchTarget().assertIsNotEnabled()
        composeRule.onNodeWithTag(CHAT_SEARCH_NEXT_TAG).assertMinTouchTarget().assertIsNotEnabled()
        composeRule.onNodeWithTag(CHAT_SEARCH_CLOSE_TAG).assertMinTouchTarget()

        // Unmatched query stays at 0 / 0 with navigation buttons disabled.
        composeRule.onNodeWithTag(CHAT_SEARCH_INPUT_TAG).performTextInput("no-such-token-xyz")
        composeRule.waitForIdle()
        composeRule.onNodeWithTag(CHAT_SEARCH_COUNTER_TAG).assertTextEquals("0 / 0")
        composeRule.onNodeWithTag(CHAT_SEARCH_NEXT_TAG).assertIsNotEnabled()

        // Search "sentinel": hits summary (1), user (2), deep collapsed diff (3), reply prose (4), reply code (5).
        composeRule.onNodeWithTag(CHAT_SEARCH_INPUT_TAG).performTextClearance()
        composeRule.onNodeWithTag(CHAT_SEARCH_INPUT_TAG).performTextInput("sentinel")
        composeRule.waitForIdle()
        composeRule.onNodeWithTag(CHAT_SEARCH_COUNTER_TAG).assertTextEquals("1 / 5")
        // Match 1 is inside collapsed Block.Summary -> auto-expanded!
        composeRule.onNodeWithText("sentinelSummaryNote", substring = true).assertIsDisplayed()

        // Step to match 2 (user) via keyboard Search action, then match 3 (deep diff inside collapsed trace/tool/diff).
        composeRule.onNodeWithTag(CHAT_SEARCH_INPUT_TAG).performImeAction()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag(CHAT_SEARCH_COUNTER_TAG).assertTextEquals("2 / 5")

        composeRule.onNodeWithTag(CHAT_SEARCH_NEXT_TAG).performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag(CHAT_SEARCH_COUNTER_TAG).assertTextEquals("3 / 5")
        // Match 3 is past line 120 inside a collapsed trace + collapsed tool step + collapsed diff -> all auto-expand!
        composeRule.onNodeWithText("sentinelDeepDiff", substring = true).assertIsDisplayed()

        // Step backward with Previous button.
        composeRule.onNodeWithTag(CHAT_SEARCH_PREV_TAG).performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag(CHAT_SEARCH_COUNTER_TAG).assertTextEquals("2 / 5")

        // Close search bar -> clears query and restores clean reading chrome.
        composeRule.onNodeWithTag(CHAT_SEARCH_CLOSE_TAG).performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag(CHAT_SEARCH_BAR_TAG).assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_360)
    fun chatScreen_inSessionSearch_preservesScrollPositionWhileStreamingAppends() {
        composeRule.mainClock.autoAdvance = false
        val fillerMessages = (1..14).joinToString(",") { idx ->
            """{"role":"user","content":"Question $idx with ${if (idx == 1) "needleTopMatch" else "routine text"}"},""" +
                """{"role":"assistant","timestamp":${idx * 1000},"content":[{"type":"text","contentIndex":0,"text":"Detailed reply $idx covering neutral surfaces, spacing, and typography across multiple lines so the list overflows the viewport cleanly."}]}"""
        }
        fun buildView(extra: String, running: Boolean): ViewDto = json.decodeFromString(
            ViewDto.serializer(),
            """
            {
              "host": {"status": "ready"},
              "running": $running,
              "messages": [
                $fillerMessages,
                {"role":"assistant","timestamp":99000,"content":[{"type":"text","contentIndex":0,"text":"Tail message $extra"}]}
              ]
            }
            """.trimIndent(),
        )

        var uiState by mutableStateOf(
            ChatUiState(
                loading = false,
                loaded = true,
                view = buildView(extra = "initial", running = false),
                title = "Long scroll search",
                project = "bangent",
            ),
        )

        composeRule.setContent {
            BangentPreviewSurface(darkTheme = false) {
                ChatScreen(
                    state = uiState,
                    actions = FakeChatActions(),
                    onBack = {},
                    onOpen = {},
                    onFiles = {},
                )
            }
        }

        composeRule.mainClock.advanceTimeBy(120)
        composeRule.onNodeWithTag(CHAT_SEARCH_OPEN_TAG).performClick()
        composeRule.runOnUiThread { Snapshot.sendApplyNotifications() }
        composeRule.mainClock.advanceTimeBy(300)
        composeRule.onNodeWithTag(CHAT_SEARCH_INPUT_TAG).performTextInput("needleTopMatch")
        composeRule.runOnUiThread { Snapshot.sendApplyNotifications() }
        composeRule.mainClock.advanceTimeBy(800)
        composeRule.onNodeWithTag(CHAT_SEARCH_COUNTER_TAG).assertTextEquals("1 / 1")
        composeRule.onNodeWithText("needleTopMatch", substring = true).assertIsDisplayed()

        // Incoming streaming chunk at the bottom must not yank viewport away from the active search match.
        composeRule.runOnUiThread {
            uiState = uiState.copy(view = buildView(extra = "streaming chunk delta", running = true))
            Snapshot.sendApplyNotifications()
        }
        composeRule.mainClock.advanceTimeBy(400)
        composeRule.onNodeWithText("needleTopMatch", substring = true).assertIsDisplayed()
        composeRule.onNodeWithContentDescription("Scroll to bottom").assertIsDisplayed()

        // Closing search hides the bar cleanly.
        composeRule.onNodeWithTag(CHAT_SEARCH_CLOSE_TAG).performClick()
        composeRule.runOnUiThread { Snapshot.sendApplyNotifications() }
        composeRule.mainClock.advanceTimeBy(400)
        composeRule.onNodeWithTag(CHAT_SEARCH_BAR_TAG).assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_412)
    fun chatScreen_copyAndShareMarkdown_redactsSecretsAndBuildsSendChooserIntent() {
        composeRule.mainClock.autoAdvance = false
        val sharedPayloads = mutableListOf<Pair<String, String>>()
        val view = json.decodeFromString(
            ViewDto.serializer(),
            """
            {
              "host": {"status": "ready"},
              "messages": [
                {"role": "user", "content": "Inspect http://localhost:3000 with Bearer abcdef1234567890 at /workspace/bangent/.env"},
                {
                  "role": "assistant",
                  "timestamp": 1000,
                  "content": [
                    {"type": "text", "contentIndex": 0, "text": "Verified safe export with `sk-proj-secretvalue12345` redacted."}
                  ]
                }
              ]
            }
            """.trimIndent(),
        )
        val state = ChatUiState(
            loading = false,
            loaded = true,
            view = view,
            title = "Export Audit",
            project = "bangent",
        )

        composeRule.setContent {
            BangentPreviewSurface(darkTheme = false) {
                ChatScreen(
                    state = state,
                    actions = FakeChatActions(),
                    onBack = {},
                    onOpen = {},
                    onFiles = {},
                    onShareMarkdownOverride = { subject, md -> sharedPayloads += subject to md },
                )
            }
        }

        composeRule.mainClock.advanceTimeBy(64)
        // Copy Markdown from overflow menu writes sanitized Markdown to clipboard and shows restrained feedback.
        composeRule.onNodeWithContentDescription("More").performClick()
        composeRule.runOnUiThread { Snapshot.sendApplyNotifications() }
        composeRule.mainClock.advanceTimeBy(200)
        composeRule.onNodeWithText("Copy Markdown").assertIsDisplayed().performClick()
        composeRule.runOnUiThread { Snapshot.sendApplyNotifications() }
        composeRule.mainClock.advanceTimeBy(250)
        composeRule.onNodeWithText("Markdown copied").assertIsDisplayed()

        val clipboard = ApplicationProvider.getApplicationContext<Context>()
            .getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        val copied = clipboard.primaryClip?.getItemAt(0)?.text?.toString().orEmpty()
        assertTrue(copied.startsWith("# Export Audit\n"))
        assertTrue(copied.contains("## You"))
        assertTrue(copied.contains("## Assistant"))
        assertFalse(copied.contains("abcdef1234567890"))
        assertFalse(copied.contains("sk-proj-secretvalue12345"))
        assertFalse(copied.contains("http://localhost:3000"))
        assertFalse(copied.contains("/workspace/bangent/.env"))

        // Share Markdown invokes share handler with safe slug filename and identical sanitized Markdown.
        composeRule.onNodeWithContentDescription("More").performClick()
        composeRule.runOnUiThread { Snapshot.sendApplyNotifications() }
        composeRule.mainClock.advanceTimeBy(200)
        composeRule.onNodeWithText("Share Markdown").assertIsDisplayed().performClick()
        composeRule.runOnUiThread { Snapshot.sendApplyNotifications() }
        composeRule.mainClock.advanceTimeBy(200)
        assertEquals(1, sharedPayloads.size)
        assertEquals("export-audit.md", sharedPayloads.single().first)
        assertEquals(copied, sharedPayloads.single().second)

        // Native chooser Intent wraps ACTION_SEND text/plain with subject and Markdown body.
        val chooser = buildShareMarkdownIntent(
            subject = sharedPayloads.single().first,
            markdown = sharedPayloads.single().second,
            chooserTitle = "Share Markdown",
        )
        assertEquals(Intent.ACTION_CHOOSER, chooser.action)
        val target = chooser.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
        assertNotNull(target)
        assertEquals(Intent.ACTION_SEND, target?.action)
        assertEquals("text/plain", target?.type)
        assertEquals("export-audit.md", target?.getStringExtra(Intent.EXTRA_SUBJECT))
        assertEquals(copied, target?.getStringExtra(Intent.EXTRA_TEXT))
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_360)
    fun chatScreen_inSessionSearch_lightEn360() = captureSearchPreview(
        darkTheme = false,
        title = "SessionSync backoff",
        query = "backoff",
        previewName = "chat_search_light_en_360",
    )

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_DARK_360)
    fun chatScreen_inSessionSearch_darkEn360() = captureSearchPreview(
        darkTheme = true,
        title = "SessionSync backoff",
        query = "backoff",
        previewName = "chat_search_dark_en_360",
    )

    @Test
    @Config(qualifiers = DeviceQualifiers.ZH_LIGHT_360)
    fun chatScreen_inSessionSearch_lightZh360() = captureSearchPreview(
        darkTheme = false,
        title = "重连退避与搜索",
        query = "backoff",
        previewName = "chat_search_light_zh_360",
    )

    @Test
    @Config(qualifiers = DeviceQualifiers.ZH_DARK_360)
    fun chatScreen_inSessionSearch_darkZh360() = captureSearchPreview(
        darkTheme = true,
        title = "重连退避与搜索",
        query = "backoff",
        previewName = "chat_search_dark_zh_360",
    )

    private fun captureSearchPreview(
        darkTheme: Boolean,
        title: String,
        query: String,
        previewName: String,
    ) {
        val view = json.decodeFromString(
            ViewDto.serializer(),
            """
            {
              "host": {"status": "ready"},
              "messages": [
                {"role": "user", "content": "Add bounded exponential backoff to SessionSync."},
                {
                  "role": "assistant",
                  "timestamp": 1000,
                  "content": [
                    {
                      "type": "text",
                      "contentIndex": 0,
                      "text": "Updated `SessionSync.kt` with bounded exponential backoff:\n\n```kotlin\nfun nextBackoffDelayMs(attempt: Int): Long = (1000L shl attempt).coerceAtMost(15_000L)\n```"
                    }
                  ]
                }
              ],
              "state": {"model": {"provider": "anthropic", "id": "claude-sonnet-4", "name": "Claude Sonnet 4"}}
            }
            """.trimIndent(),
        )
        val state = ChatUiState(
            loading = false,
            loaded = true,
            view = view,
            title = title,
            project = "bangent",
        )

        composeRule.setContent {
            BangentPreviewSurface(darkTheme = darkTheme) {
                ChatScreen(
                    state = state,
                    actions = FakeChatActions(),
                    onBack = {},
                    onOpen = {},
                    onFiles = {},
                )
            }
        }

        composeRule.onNodeWithTag(CHAT_SEARCH_OPEN_TAG).performClick()
        composeRule.onNodeWithTag(CHAT_SEARCH_INPUT_TAG).performTextInput(query)
        composeRule.waitForIdle()
        composeRule.onNodeWithTag(CHAT_SEARCH_COUNTER_TAG).assertTextEquals("1 / 3")
        composeRule.onNodeWithTag(CHAT_SEARCH_NEXT_TAG).performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag(CHAT_SEARCH_COUNTER_TAG).assertTextEquals("2 / 3")
        composeRule.onRoot().captureRoboImage(previewFile(previewName))
    }

    private fun archivedChatState(title: String): ChatUiState {
        val view = json.decodeFromString(
            ViewDto.serializer(),
            """
            {
              "host": {"status": "ready"},
              "messages": [
                {"role": "user", "content": "Review the release checklist before archiving."},
                {
                  "role": "assistant",
                  "timestamp": 1000,
                  "content": [
                    {"type": "text", "contentIndex": 0, "text": "All release artifacts and checksums are verified."}
                  ]
                }
              ]
            }
            """.trimIndent(),
        )
        return ChatUiState(
            loading = false,
            loaded = true,
            view = view,
            title = title,
            project = "bangent",
            archived = true,
        )
    }

    private class FakeChatActions : ChatActions {
        var onDraft: (String) -> Unit = {}
        var onArchive: (Boolean) -> Unit = {}
        val archiveCalls = mutableListOf<Boolean>()
        var tracePayload: Map<Long, List<JsonObject>>? = null
        val toolOutputs = mutableMapOf<String, ToolOutput>()
        val traceCalls = mutableListOf<Pair<String, TraceRange>>()
        val toolResultCalls = mutableListOf<String>()
        val commandsRun = mutableListOf<BuiltinCommand>()
        val mentionQueries = mutableListOf<String?>()
        var loadChoicesCalls = 0

        override fun onDraftChange(text: String) = onDraft(text)
        override fun send(behavior: String?) = Unit
        override fun attach(files: List<PickedFile>) = Unit
        override fun removeAttachment(index: Int) = Unit
        override fun runCommand(command: BuiltinCommand) {
            commandsRun += command
        }
        override fun chooseFork(entryId: String?) = Unit
        override fun setShared(shared: Boolean) = Unit
        override fun loadProjects() = Unit
        override fun moveTo(project: String) = Unit
        override fun searchMentions(query: String?) {
            mentionQueries += query
        }
        override fun askFile(path: String) = Unit
        override fun consumeOpened() = Unit
        override fun sharedPage(): String = "https://pi.home.lan/s/s1"
        override fun abort() = Unit
        override fun trust(choice: String) = Unit
        override fun answerValue(dialogId: String, value: String) = Unit
        override fun answerConfirmed(dialogId: String, confirmed: Boolean) = Unit
        override fun cancelDialog(dialogId: String) = Unit
        override fun loadChoices() {
            loadChoicesCalls++
        }
        override fun selectModel(provider: String, modelId: String) = Unit
        override fun selectThinking(level: String) = Unit
        override fun loadStats(quiet: Boolean) = Unit
        override fun rename(title: String) = Unit
        override fun archive(archived: Boolean) {
            archiveCalls += archived
            onArchive(archived)
        }
        override fun delete() = Unit
        override fun compact() = Unit
        override fun dismissError() = Unit
        override suspend fun loadTrace(epoch: String, range: TraceRange): Map<Long, List<JsonObject>>? {
            traceCalls += epoch to range
            return tracePayload
        }
        override suspend fun loadToolResult(callId: String): ToolOutput? {
            toolResultCalls += callId
            return toolOutputs[callId]
        }
    }
}
