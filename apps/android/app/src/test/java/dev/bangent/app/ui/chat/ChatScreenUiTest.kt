package dev.bangent.app.ui.chat

import android.app.Application
import android.content.ClipboardManager
import android.view.View
import androidx.activity.compose.LocalOnBackPressedDispatcherOwner
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.click
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.isDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeDown
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.Density
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.github.takahirom.roborazzi.captureRoboImage
import dev.bangent.app.data.AppPreferences
import dev.bangent.app.data.BuiltinCommand
import dev.bangent.app.data.ChatReducer
import dev.bangent.app.data.ChoicesDto
import dev.bangent.app.data.CommandDto
import dev.bangent.app.data.ContextUsageDto
import dev.bangent.app.data.HistoryHttp
import dev.bangent.app.data.SessionHistorySearch
import dev.bangent.app.data.hit
import dev.bangent.app.data.jsonAnswer
import dev.bangent.app.data.page
import dev.bangent.app.data.pickedFileFromBytes
import dev.bangent.app.data.searchBatch
import dev.bangent.app.data.testAnchor
import dev.bangent.app.data.user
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
import kotlinx.coroutines.CompletableDeferred
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import java.util.concurrent.CopyOnWriteArrayList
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
    fun chatDetailsRevealBothFullNamesWhileRunningAndFollowTheCurrentChat() {
        val actions = FakeChatActions()
        var state by mutableStateOf(ChatUiState(
            loading = false, loaded = true, view = ViewDto(running = true),
            title = "É中Pi · " + "RetryPolicy".repeat(9) + "-A",
            project = "工作区" + "LongProject".repeat(8) + "-B",
            draft = "Keep my draft",
        ))
        composeRule.setContent {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, 2f)) {
                BangentPreviewSurface(darkTheme = false) {
                    ChatScreen(state, actions, { error("Left chat") }, {}, {})
                }
            }
        }

        val header = composeRule.onNode(hasText(state.title) and hasText("Running")).assertMinTouchTarget()
        val semantics = header.fetchSemanticsNode().config
        assertEquals(Role.Button, semantics[SemanticsProperties.Role])
        assertEquals("View chat details", semantics[SemanticsActions.OnClick].label)
        header.performTouchInput { click() }
        val inDetails = hasAnyAncestor(isDialog())
        for (value in listOf(state.title, state.project)) {
            val layouts = mutableListOf<TextLayoutResult>()
            composeRule.onNode(inDetails and hasText(value)).performScrollTo().assertIsDisplayed()
                .performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(layouts) }
            val layout = layouts.single()
            assertTrue(layout.lineCount > 1 && !layout.hasVisualOverflow)
            assertEquals(value.length, layout.getLineEnd(layout.lineCount - 1, visibleEnd = true))
        }
        composeRule.onNodeWithText("Close").assertMinTouchTarget().performClick()
        composeRule.onNode(isDialog()).assertDoesNotExist()
        composeRule.onNodeWithText("Keep my draft").assertIsDisplayed()

        composeRule.runOnIdle { state = state.copy(title = "", project = ".", view = ViewDto()) }
        composeRule.onNodeWithContentDescription("More").performClick()
        composeRule.onNodeWithText("Chat details").assertIsDisplayed().assertMinTouchTarget().performClick()
        composeRule.onNode(inDetails and hasText("New chat")).assertIsDisplayed()
        composeRule.onNode(inDetails and hasText("Workspace root")).assertIsDisplayed()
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
    fun savedHistoryLocatesOnlyWhenSelectedAndBackRestoresTheLiveChat() = HistoryHttp().use { http ->
        val body = "Earlier needle, then second needle."
        val first = hit(0, offset = body.indexOf("needle"))
        val second = hit(0, offset = body.lastIndexOf("needle"), occurrence = 1)
        val reads = CopyOnWriteArrayList<String?>()
        http.handle { request ->
            when (request.url.encodedPath) {
                "/api/sessions/thread/search" -> jsonAnswer(searchBatch(first, second))
                "/api/sessions/thread/history" -> {
                    reads += request.url.queryParameter("before")
                    jsonAnswer(page(null, user(body)))
                }
                else -> jsonAnswer("{}", 404)
            }
        }
        fun live(text: String) = json.decodeFromString<ViewDto>("""{"messages":[${user(text)}]}""")
        var state by mutableStateOf(ChatUiState(
            loading = false,
            loaded = true,
            view = live("Recent live chat"),
            title = "Case notes",
            historyBefore = "hist-a:29",
            traceEpoch = "hist-a",
            draft = "Keep my draft",
            attachments = listOf(pickedFileFromBytes("plan.txt", "text/plain", byteArrayOf(1))),
        ))
        var nativeBack: () -> Unit = {}
        var exits = 0
        composeRule.setContent {
            val scope = rememberCoroutineScope()
            val history = remember { SessionHistorySearch(http.api, "thread", scope).also { it.observeSnapshot(testAnchor) } }
            val dispatcher = checkNotNull(LocalOnBackPressedDispatcherOwner.current).onBackPressedDispatcher
            SideEffect { nativeBack = dispatcher::onBackPressed }
            BangentPreviewSurface(darkTheme = false) {
                ChatScreen(state, remember { FakeChatActions() }, { exits++ }, {}, {}, history = history)
            }
        }
        composeRule.onNodeWithText("Recent live chat").assertIsDisplayed()
        composeRule.onNodeWithTag(CHAT_SEARCH_OPEN_TAG).assertMinTouchTarget().performClick()
        composeRule.onNodeWithTag(CHAT_SEARCH_NEXT_TAG).assertMinTouchTarget().assertIsNotEnabled()
        composeRule.onNodeWithTag(CHAT_SEARCH_INPUT_TAG).performTextInput("needle")
        composeRule.waitUntil(5000) {
            composeRule.onAllNodes(hasTestTag(CHAT_SEARCH_COUNTER_TAG), useUnmergedTree = true).fetchSemanticsNodes().singleOrNull()
                ?.config?.get(SemanticsProperties.Text)?.singleOrNull()?.text == "2"
        }
        assertTrue(reads.isEmpty())
        composeRule.onNodeWithTag(CHAT_HISTORY_FOCUS_TAG).assertDoesNotExist()
        composeRule.onNodeWithTag(CHAT_SEARCH_PREV_TAG).performClick()
        composeRule.waitUntil(5000) {
            composeRule.onAllNodes(hasTestTag(CHAT_HISTORY_FOCUS_TAG), useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithTag(CHAT_SEARCH_COUNTER_TAG).assertTextEquals("2 / 2")
        val highlighted = composeRule.onNodeWithTag(CHAT_HISTORY_FOCUS_TAG, useUnmergedTree = true)
            .assertIsDisplayed().fetchSemanticsNode().config[SemanticsProperties.Text].single()
        assertEquals(body, highlighted.text)
        assertEquals(second.offset, highlighted.spanStyles.single().start)
        assertEquals(second.offset + second.length, highlighted.spanStyles.single().end)
        assertEquals(listOf("hist-a:1"), reads)

        composeRule.runOnIdle { state = state.copy(view = live("Recent live update")) }
        composeRule.onNodeWithTag(CHAT_HISTORY_FOCUS_TAG).assertIsDisplayed()
        composeRule.runOnIdle { nativeBack() }
        composeRule.onNodeWithTag(CHAT_HISTORY_FOCUS_TAG).assertDoesNotExist()
        composeRule.onNodeWithText("Recent live update").assertIsDisplayed()
        composeRule.runOnIdle { nativeBack() }
        composeRule.onNodeWithTag(CHAT_SEARCH_BAR_TAG).assertDoesNotExist()
        composeRule.onNodeWithText("Keep my draft").assertIsDisplayed()
        composeRule.onNodeWithText("plan.txt").assertIsDisplayed()
        assertEquals(0, exits)
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_412)
    fun readingNearTheTopLoadsEarlierByItselfAndKeepsTheFirstVisibleMessageInPlace() {
        fun messages(lines: List<String>) = json.decodeFromString<ViewDto>(
            """{"messages":[${lines.joinToString(",", transform = ::user)}]}""",
        )
        val current = (1..10).map { "Current message $it" }
        var state by mutableStateOf(ChatUiState(
            loading = false, loaded = true, traceEpoch = "hist-a", historyBefore = "hist-a:16", view = messages(current),
        ))
        var asked = 0
        val actions = FakeChatActions().apply { onEarlier = { asked++ } }
        composeRule.setContent {
            BangentPreviewSurface(darkTheme = false) { ChatScreen(state, actions, {}, {}, {}) }
        }
        composeRule.onNodeWithTag(CHAT_THREAD_TAG).performScrollToIndex(0)
        composeRule.waitUntil(5_000) { asked > 0 }
        val prompt = composeRule.onNodeWithText("Current message 1").assertIsDisplayed()
        val originalTop = prompt.fetchSemanticsNode().boundsInRoot.top
        composeRule.runOnIdle { state = state.copy(historyBefore = null, view = messages((1..16).map { "Much earlier $it" } + current)) }
        prompt.assertIsDisplayed()
        assertEquals("Prepending must keep the visible prompt in place", originalTop, prompt.fetchSemanticsNode().boundsInRoot.top, 1f)
        assertEquals(1, asked)
        composeRule.onNodeWithTag(CHAT_HISTORY_START_TAG).assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_412)
    fun sendingFromNearTheTopFollowsTheReplyWhenThePageAboveArrivesFirst() = sendFromNearTheTop(pageFirst = true)

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_412)
    fun sendingFromNearTheTopFollowsTheReplyWhenThePageAboveArrivesAfterIt() = sendFromNearTheTop(pageFirst = false)

    private fun sendFromNearTheTop(pageFirst: Boolean) {
        fun messages(lines: List<String>, reply: Boolean = false) = json.decodeFromString<ViewDto>(
            """{"messages":[${lines.joinToString(",", transform = ::user)}${if (reply) "," + assistantReply() else ""}]}""",
        )
        val current = (1..24).map { "Current message $it\nSecond line\nThird line" }
        val earlier = (1..16).map { "Much earlier $it" }
        var state by mutableStateOf(ChatUiState(
            loading = false, loaded = true, traceEpoch = "hist-a", historyBefore = "hist-a:16", view = messages(current), draft = "Ship it",
        ))
        var asked = 0
        val actions = FakeChatActions().apply { onEarlier = { asked++ } }
        composeRule.setContent {
            BangentPreviewSurface(darkTheme = false) { ChatScreen(state, actions, {}, {}, {}) }
        }
        composeRule.onNodeWithTag(CHAT_THREAD_TAG).performScrollToIndex(0)
        composeRule.waitUntil(5_000) { asked > 0 }
        composeRule.onNodeWithContentDescription("Send").performClick()
        val page = state.copy(historyBefore = null, view = messages(earlier + current))
        if (pageFirst) {
            composeRule.runOnIdle { state = page }
            composeRule.runOnIdle { state = page.copy(draft = "", view = messages(earlier + current + "Ship it", reply = true)) }
        } else {
            composeRule.runOnIdle { state = state.copy(draft = "", view = messages(current + "Ship it", reply = true)) }
            composeRule.runOnIdle { state = page.copy(draft = "", view = messages(earlier + current + "Ship it", reply = true)) }
        }
        composeRule.waitForIdle()
        composeRule.onNodeWithText(REPLY, substring = true).assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_412)
    fun jumpLeavesTheWholeThreadReadableAndCodeCopyable() = checkJumpWhileReading(streaming = false)

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_360)
    fun liveJumpLeavesTheWholeThreadReadableWithLargeTypeAndIme() = checkJumpWhileReading(streaming = true)

    private fun checkJumpWhileReading(streaming: Boolean) {
        val code = "val timeout = 15_000L"
        val first = assistantReply("Keep reading.\\n\\n```kotlin\\n$code\\n```")
        val messages = listOf(user("Earlier code"), first) + (1..24).map { user("Later $it") }
        val view = json.decodeFromString<ViewDto>("""{"messages":[${messages.joinToString(",")}]}""")
        var state by mutableStateOf(ChatUiState(
            loading = false, loaded = true, view = view, title = "SessionSync backoff & 代码", project = "bangent", draft = "Unsaved draft",
        ))
        val actions = object : ChatActions by FakeChatActions() {
            override fun send(behavior: String?) = error("Unexpected Send")
            override fun abort() = error("Unexpected Stop")
        }
        lateinit var root: View
        composeRule.setContent {
            root = LocalView.current
            val density = Density(LocalDensity.current.density, if (streaming) 1.3f else 1f)
            CompositionLocalProvider(LocalDensity provides density) {
                BangentPreviewSurface(darkTheme = false) { ChatScreen(state, actions, {}, {}, {}) }
            }
        }
        val editor = composeRule.onNodeWithText("Unsaved draft").performClick().assertIsFocused()
        val jump = composeRule.onNodeWithContentDescription("Scroll to bottom")
        val thread = composeRule.onNodeWithTag(CHAT_THREAD_TAG)
        jump.assertDoesNotExist()
        if (streaming) setIme(root, 420)
        val viewport = thread.fetchSemanticsNode().boundsInRoot
        thread.performScrollToIndex(0)
        val line = composeRule.onNodeWithText(code).assertIsDisplayed()
        val anchor = line.fetchSemanticsNode().boundsInRoot
        jump.assertIsDisplayed()
        if (streaming) composeRule.runOnIdle {
            state = state.copy(view = view.copy(running = true, streaming = json.parseToJsonElement(assistantReply()).jsonObject))
        }
        val button = jump.assertIsDisplayed().assertMinTouchTarget().fetchSemanticsNode()
        assertEquals(Role.Button, button.config[SemanticsProperties.Role])
        assertEquals(if (streaming) "Generating response" else null, button.config.getOrNull(SemanticsProperties.StateDescription))
        assertTrue("Jump must not cover any reading position", !button.boundsInRoot.overlaps(viewport))
        val title = composeRule.onNodeWithText(state.title).assertIsDisplayed().fetchSemanticsNode()
        assertTrue("Title must stay clear of Jump", !button.boundsInRoot.overlaps(title.boundsInRoot))
        for (label in listOf("Back", "Search in chat", "Open files", "More")) {
            val other = composeRule.onNodeWithContentDescription(label).assertIsDisplayed().assertMinTouchTarget()
            assertTrue("Jump must not cover $label", !button.boundsInRoot.overlaps(other.fetchSemanticsNode().boundsInRoot))
        }
        composeRule.onNodeWithContentDescription("Copy code").performTouchInput { click() }
        composeRule.runOnIdle {
            val clipboard = root.context.getSystemService(ClipboardManager::class.java)
            assertEquals(code, clipboard?.primaryClip?.getItemAt(0)?.text?.toString())
        }
        assertEquals(viewport, thread.fetchSemanticsNode().boundsInRoot)
        assertEquals(anchor, line.fetchSemanticsNode().boundsInRoot)
        jump.performTouchInput { click(if (streaming) Offset(button.size.width - 2f, 2f) else center) }
        composeRule.onNodeWithText(if (streaming) REPLY else "Later 24").assertIsDisplayed()
        jump.assertDoesNotExist()
        editor.assertIsFocused()
        assertEquals(viewport, thread.fetchSemanticsNode().boundsInRoot)
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_412)
    fun sendingWithImeFollowsAReplyThatArrivesBeforeTheKeyboardCloses() = checkReplyAcrossIme(send = true, replyFirst = true)

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_412)
    fun sendingWithImeFollowsAReplyThatArrivesAfterTheKeyboardCloses() = checkReplyAcrossIme(send = true, replyFirst = false)

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_412)
    fun closingImeAndReceivingAPassiveReplyKeepsTheOldReadingPosition() = checkReplyAcrossIme(send = false, replyFirst = true)

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_412)
    fun readingBackAfterSendKeepsTheAnchorUntilAnotherSend() = checkReplyAcrossIme(send = true, replyFirst = true, readBack = true)

    private fun checkReplyAcrossIme(send: Boolean, replyFirst: Boolean, readBack: Boolean = false) {
        val old = (1..24).map { user("Earlier turn $it\nSecond line\nThird line") }
        fun view(messages: List<String>) = json.decodeFromString<ViewDto>("""{"messages":[${messages.joinToString(",")}]}""")
        var state by mutableStateOf(ChatUiState(loading = false, loaded = true, draft = "Ship it", view = view(old)))
        var sends = 0
        val actions = object : ChatActions by FakeChatActions() {
            override fun send(behavior: String?) {
                sends++
                state = state.copy(draft = "")
            }
        }
        lateinit var root: View
        composeRule.setContent {
            root = LocalView.current
            BangentPreviewSurface(darkTheme = false) { ChatScreen(state, actions, {}, {}, {}) }
        }
        val thread = composeRule.onNodeWithTag(CHAT_THREAD_TAG)
        fun height() = thread.fetchSemanticsNode().boundsInRoot.height
        val fullHeight = height()
        setIme(root, 500)
        assertTrue("The injected IME inset must shrink the measured thread", height() < fullHeight)
        thread.performScrollToIndex(0)
        val oldTurn = composeRule.onNodeWithText("Earlier turn 1\nSecond line\nThird line")
        oldTurn.assertIsDisplayed()
        val oldTop = oldTurn.fetchSemanticsNode().boundsInRoot.top
        val jump = composeRule.onNodeWithContentDescription("Scroll to bottom").assertIsDisplayed()
        if (send) composeRule.onNodeWithContentDescription("Send").performClick()
        composeRule.waitForIdle()
        // Drive enough consecutive insets to move the measured last row before the reply.
        setIme(root, 640)
        setIme(root, 803)
        val chosenTurn = if (readBack) {
            thread.performTouchInput { swipeDown() }
            val visible = composeRule.onAllNodesWithText("Earlier turn ", substring = true).fetchSemanticsNodes()
                .first { it.boundsInRoot.height >= it.size.height - 1f }
            composeRule.onNodeWithText(visible.config[SemanticsProperties.Text].single().text)
        } else oldTurn
        val anchorTop = if (readBack) chosenTurn.fetchSemanticsNode().boundsInRoot.top else oldTop
        fun receive() = composeRule.runOnIdle {
            val precedingText = (1..24).joinToString("\n") { "This is line $it of the new turn." }
            state = state.copy(view = view(old + user(precedingText) + assistantReply()))
        }
        if (replyFirst) receive()
        setIme(root, 0)
        assertEquals("The thread was laid out again after hide", fullHeight, height(), 1f)
        if (!replyFirst) receive()
        assertEquals(if (send) 1 else 0, sends)
        val reply = composeRule.onNodeWithText(REPLY)
        if (!send || readBack) {
            chosenTurn.assertIsDisplayed()
            assertEquals(anchorTop, chosenTurn.fetchSemanticsNode().boundsInRoot.top, 1f)
            jump.assertIsDisplayed()
            if (readBack) {
                assertTrue("The incoming reply must not replace the chosen reading position", !reply.isDisplayed())
                composeRule.runOnIdle { state = state.copy(draft = "Ship the next turn") }
                composeRule.onNodeWithContentDescription("Send").performClick()
                reply.assertIsDisplayed()
                assertEquals(2, sends)
            } else {
                reply.assertDoesNotExist()
            }
        } else {
            reply.assertIsDisplayed()
            jump.assertDoesNotExist()
        }
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_412)
    fun passivePinnedChatFollowsNewTextDuringSearchAndAfterClosingIt() = passivePinnedUpdate(search = true)

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_412)
    fun passivePinnedChatFollowsNewTextWhilePausedAndAfterResuming() = passivePinnedUpdate(search = false)

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_412)
    fun reopeningAfterSendRestoresOrdinaryPassiveFollowing() = passivePinnedUpdate(search = true, reopen = true)

    private fun passivePinnedUpdate(search: Boolean, reopen: Boolean = false) {
        val initial = (1..4).map { user("Recent turn $it") }
        fun view(messages: List<String>) = json.decodeFromString<ViewDto>("""{"messages":[${messages.joinToString(",")}]}""")
        var state by mutableStateOf(ChatUiState(loading = false, loaded = true, view = view(initial), draft = if (reopen) "Ship it" else ""))
        var chatOpen by mutableStateOf(true)
        var sends = 0
        val lifecycle = ChatTestLifecycle()
        val actions = object : ChatActions by FakeChatActions() {
            override fun send(behavior: String?) {
                sends++
                state = state.copy(draft = "")
            }
        }
        composeRule.setContent {
            BangentPreviewSurface(darkTheme = false) {
                CompositionLocalProvider(LocalLifecycleOwner provides lifecycle) {
                    if (chatOpen) ChatScreen(state, actions, { chatOpen = false }, {}, {})
                }
            }
        }
        composeRule.runOnIdle { lifecycle.lifecycle.currentState = Lifecycle.State.RESUMED }
        val thread = composeRule.onNodeWithTag(CHAT_THREAD_TAG)
        if (reopen) {
            composeRule.onNodeWithContentDescription("Send").performClick()
            composeRule.onNodeWithContentDescription("Back").performClick()
            thread.assertDoesNotExist()
            composeRule.runOnIdle { chatOpen = true }
        }
        fun assertFullHeight(text: String, phase: String) {
            val node = composeRule.onNodeWithText(text).assertIsDisplayed().fetchSemanticsNode()
            val viewport = thread.fetchSemanticsNode().boundsInRoot
            val bounds = node.boundsInRoot
            assertTrue("$phase: the whole row must be inside the thread", bounds.top >= viewport.top && bounds.bottom <= viewport.bottom)
            assertEquals("$phase: the row must not be clipped", node.size.height.toFloat(), bounds.height, 1f)
        }
        val searchBar = composeRule.onNodeWithTag(CHAT_SEARCH_BAR_TAG)
        assertFullHeight("Recent turn 4", "initial tail")
        if (search) {
            composeRule.onNodeWithTag(CHAT_SEARCH_OPEN_TAG).performClick()
            searchBar.assertIsDisplayed()
        } else {
            composeRule.runOnIdle { lifecycle.lifecycle.currentState = Lifecycle.State.STARTED }
        }
        assertFullHeight("Recent turn 4", "tail before passive update")

        val newTurns = (1..24).map { user("Turn $it from another client") }
        composeRule.runOnIdle { state = state.copy(view = view(initial + newTurns + assistantReply())) }
        assertFullHeight(REPLY, "tail updated during ${if (search) "search" else "pause"}")
        assertTrue("The old tail must scroll out of view", !composeRule.onNodeWithText("Recent turn 4").isDisplayed())
        if (search) {
            searchBar.assertIsDisplayed()
            composeRule.onNodeWithTag(CHAT_SEARCH_CLOSE_TAG).performClick()
            searchBar.assertDoesNotExist()
        } else {
            composeRule.runOnIdle { lifecycle.lifecycle.currentState = Lifecycle.State.RESUMED }
        }
        assertFullHeight(REPLY, "tail after ${if (search) "closing search" else "resuming"}")
        assertEquals(if (reopen) 1 else 0, sends)
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_412)
    fun openingSearchStopsSendFollowInsteadOfMovingTheReadingPositionBehindIt() = pauseAfterSend(search = true)

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_412)
    fun pausingStopsSendFollowAndResumingDoesNotRestoreIt() = pauseAfterSend(search = false)

    private fun pauseAfterSend(search: Boolean) {
        val old = (1..24).map { user("Earlier turn $it") }
        fun view(messages: List<String>) = json.decodeFromString<ViewDto>("""{"messages":[${messages.joinToString(",")}]}""")
        var state by mutableStateOf(ChatUiState(loading = false, loaded = true, draft = "Ship it", view = view(old)))
        val actions = FakeChatActions()
        val lifecycle = ChatTestLifecycle()
        composeRule.setContent {
            BangentPreviewSurface(darkTheme = false) {
                CompositionLocalProvider(LocalLifecycleOwner provides lifecycle) {
                    ChatScreen(state, actions, {}, {}, {})
                }
            }
        }
        composeRule.runOnIdle { lifecycle.lifecycle.currentState = Lifecycle.State.RESUMED }
        val thread = composeRule.onNodeWithTag(CHAT_THREAD_TAG)
        val anchor = composeRule.onNodeWithText("Earlier turn 20")
        fun anchorOffset() = anchor.assertIsDisplayed().fetchSemanticsNode().positionInRoot.y -
            thread.fetchSemanticsNode().positionInRoot.y
        composeRule.onNodeWithContentDescription("Send").performClick()
        val searchBar = composeRule.onNodeWithTag(CHAT_SEARCH_BAR_TAG)
        if (search) {
            composeRule.onNodeWithTag(CHAT_SEARCH_OPEN_TAG).performClick()
            searchBar.assertIsDisplayed()
        } else {
            composeRule.runOnIdle { lifecycle.lifecycle.currentState = Lifecycle.State.STARTED }
        }
        val offset = anchorOffset()
        val added = (1..20).map { user("Newer turn $it") } + assistantReply()
        composeRule.runOnIdle { state = state.copy(view = view(old + added)) }
        assertEquals("The transcript must not jump while Send follow is paused", offset, anchorOffset(), 1f)
        if (search) {
            composeRule.onNodeWithTag(CHAT_SEARCH_CLOSE_TAG).performClick()
            searchBar.assertDoesNotExist()
        } else {
            composeRule.runOnIdle { lifecycle.lifecycle.currentState = Lifecycle.State.RESUMED }
        }
        assertEquals("Returning must not restore Send follow", offset, anchorOffset(), 1f)
        assertTrue(!composeRule.onNodeWithText(REPLY).isDisplayed())
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_412)
    fun resultWaitsForTheResumedTranscript() {
        val lifecycle = ChatTestLifecycle()
        val seen = mutableListOf<String>()
        val prompts = (1..24).joinToString(",") { user("Earlier turn $it") }
        val view = json.decodeFromString<ViewDto>("""{"messages":[$prompts,${assistantReply()}],"resultId":"r1"}""")
        var state by mutableStateOf(ChatUiState(loading = false, loaded = true, view = view))
        val actions = FakeChatActions()
        composeRule.setContent {
            BangentPreviewSurface(darkTheme = false) {
                CompositionLocalProvider(LocalLifecycleOwner provides lifecycle) {
                    ChatScreen(state, actions, {}, {}, {}, onResultVisible = { seen += it })
                }
            }
        }
        composeRule.runOnIdle { lifecycle.lifecycle.currentState = Lifecycle.State.STARTED }
        composeRule.runOnIdle {
            assertTrue(seen.isEmpty())
            lifecycle.lifecycle.currentState = Lifecycle.State.RESUMED
        }
        composeRule.onNodeWithText(REPLY).assertIsDisplayed()
        composeRule.runOnIdle {
            assertEquals(listOf("r1"), seen)
            lifecycle.lifecycle.currentState = Lifecycle.State.STARTED
        }
        composeRule.runOnIdle { state = state.copy(view = view.copy(resultId = "r2")) }
        composeRule.runOnIdle {
            assertEquals(listOf("r1"), seen)
            lifecycle.lifecycle.currentState = Lifecycle.State.RESUMED
        }
        composeRule.runOnIdle { assertEquals(listOf("r1", "r2"), seen) }
        val thread = composeRule.onNodeWithTag(CHAT_THREAD_TAG)
        thread.performScrollToIndex(0)
        val reminder = json.parseToJsonElement(
            """{"type":"message_end","resultId":"r3","message":{"role":"custom","display":true,"content":"Reminder"}}""",
        ).jsonObject
        composeRule.runOnIdle { state = state.copy(view = ChatReducer.fold(state.view, reminder).view) }
        composeRule.runOnIdle { assertEquals(listOf("r1", "r2"), seen) }
        thread.performScrollToIndex(25)
        composeRule.onNodeWithText("Reminder").assertIsDisplayed()
        composeRule.runOnIdle { assertEquals(listOf("r1", "r2", "r3"), seen) }
    }

    private class ChatTestLifecycle : LifecycleOwner {
        override val lifecycle = LifecycleRegistry(this)
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_412)
    fun aReplyThatFitsAfterImeHideStaysFullyVisibleWhenTheOpenTraceAboveItLoads() {
        val trace = """
            {"role":"assistant","timestamp":500,"content":[
                {"type":"traceSummary","contentIndex":0,"endIndex":2,"calls":["edit-1"],"thoughts":1}
            ]},
            {"role":"toolResult","toolCallId":"edit-1","toolName":"edit","isError":false,"content":[],"outputDeferred":true}
        """.trimIndent()
        val old = (1..24).map { user("Earlier turn $it") } + trace + user("A previous prompt near the tail")
        fun view(messages: List<String>) = json.decodeFromString<ViewDto>("""{"messages":[${messages.joinToString(",")}]}""")
        var state by mutableStateOf(ChatUiState(loading = false, loaded = true, draft = "Ship it", traceEpoch = "e1", view = view(old)))
        val details = CompletableDeferred<Map<Long, List<JsonObject>>>()
        val requested = CompletableDeferred<TraceRange>()
        val actions = object : ChatActions by FakeChatActions() {
            override fun send(behavior: String?) {
                state = state.copy(draft = "", view = view(old + user("Ship it")))
            }

            override suspend fun loadTrace(epoch: String, range: TraceRange): Map<Long, List<JsonObject>> {
                requested.complete(range)
                return details.await()
            }
        }
        lateinit var root: View
        composeRule.setContent {
            root = LocalView.current
            BangentPreviewSurface(darkTheme = false) { ChatScreen(state, actions, {}, {}, {}) }
        }
        val thread = composeRule.onNodeWithTag(CHAT_THREAD_TAG)
        val fullHeight = thread.fetchSemanticsNode().size.height
        setIme(root, 500)
        assertTrue(thread.fetchSemanticsNode().size.height < fullHeight)
        thread.performScrollToIndex(24)
        composeRule.onNodeWithContentDescription("Show more").assertIsDisplayed().performClick()
        composeRule.waitUntil(5_000) { requested.isCompleted }
        composeRule.onNodeWithContentDescription("Send").performClick()
        val text = "$REPLY " + "The console confirmed the previous changes and reported the expected final result. ".repeat(3).trimEnd()
        composeRule.runOnIdle { state = state.copy(view = view(old + user("Ship it") + assistantReply(text))) }
        setIme(root, 0)
        assertEquals(fullHeight, thread.fetchSemanticsNode().size.height)
        val reply = composeRule.onNodeWithText(text).assertIsDisplayed()
        fun assertFullReply() {
            val node = reply.fetchSemanticsNode()
            assertEquals("The reply must not be clipped", node.size.height.toFloat(), node.boundsInRoot.height, 1f)
        }
        assertFullReply()

        composeRule.runOnIdle {
            details.complete(mapOf(24L to json.parseToJsonElement(
                """[
                    {"type":"thinking","contentIndex":0,"thinking":"Checking the previous change."},
                    {"type":"toolCall","contentIndex":1,"id":"edit-1","name":"edit","arguments":{"path":"Previous.kt"}}
                ]""",
            ).jsonArray.map { it.jsonObject }))
        }
        composeRule.onNodeWithText("edit Previous.kt").assertIsDisplayed()
        assertEquals(fullHeight, thread.fetchSemanticsNode().size.height)
        assertFullReply()
    }

    private fun setIme(root: View, bottom: Int) {
        composeRule.runOnIdle {
            val insets = WindowInsetsCompat.Builder()
                .setInsets(WindowInsetsCompat.Type.ime(), Insets.of(0, 0, 0, bottom))
                .setVisible(WindowInsetsCompat.Type.ime(), bottom > 0)
                .build()
            ViewCompat.dispatchApplyWindowInsets(root, insets)
        }
        composeRule.waitForIdle()
    }

    private fun assistantReply(text: String = REPLY) =
        """{"role":"assistant","timestamp":1000,"content":[{"type":"text","contentIndex":0,"text":"$text"}]}"""

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_412)
    fun aFailedEarlierReadWaitsForRetry() {
        val view = json.decodeFromString<ViewDto>("""{"messages":[${user("Current message")}]}""")
        val state = ChatUiState(loading = false, loaded = true, traceEpoch = "hist-a", historyBefore = "hist-a:16", view = view, earlier = EarlierHistory.Failed)
        var asked = 0
        val actions = FakeChatActions().apply { onEarlier = { asked++ } }
        composeRule.setContent {
            BangentPreviewSurface(darkTheme = false) { ChatScreen(state, actions, {}, {}, {}) }
        }
        composeRule.onNodeWithText("Could not load these messages.").assertIsDisplayed()
        composeRule.waitForIdle()
        assertEquals("A failed read is not retried by itself", 0, asked)
        composeRule.onNode(hasText("Retry") and hasAnyAncestor(hasTestTag(CHAT_HISTORY_START_TAG))).assertMinTouchTarget().performClick()
        assertEquals(1, asked)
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

        var onEarlier: () -> Unit = {}
        override fun loadEarlier() = onEarlier()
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

private const val REPLY = "Shipped: every check passed."
