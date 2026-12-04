package dev.bangent.app.ui.usage

import android.app.Application
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import com.github.takahirom.roborazzi.captureRoboImage
import dev.bangent.app.data.ContextUsageDto
import dev.bangent.app.data.ModelUsageDto
import dev.bangent.app.data.ProjectUsageDto
import dev.bangent.app.data.StatsDto
import dev.bangent.app.data.TokenTotalsDto
import dev.bangent.app.data.TurnDto
import dev.bangent.app.data.UsageDayDto
import dev.bangent.app.data.UsageReportDto
import dev.bangent.app.data.UsageTotalsDto
import dev.bangent.app.data.ViewDto
import dev.bangent.app.ui.BangentPreviewSurface
import dev.bangent.app.ui.DeviceQualifiers
import dev.bangent.app.ui.assertMinTouchHeight
import dev.bangent.app.ui.chat.ChatUiState
import dev.bangent.app.ui.previewFile
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertNotEquals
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
class UsageScreenUiTest {
    @get:Rule
    val composeRule = createComposeRule()

    private fun sampleReport(): UsageReportDto = UsageReportDto(
        timeZone = "UTC",
        from = "2025-11-30",
        to = "2026-12-04",
        total = UsageTotalsDto(
            tokens = TokenTotalsDto(input = 40_000, output = 18_000, cacheRead = 160_000, cacheWrite = 0, total = 218_000),
            cost = 4.25,
            calls = 96,
        ),
        days = listOf(
            UsageDayDto(date = "2026-11-18", tokens = TokenTotalsDto(total = 12_000), cost = 0.28, calls = 5),
            UsageDayDto(date = "2026-11-25", tokens = TokenTotalsDto(total = 28_000), cost = 0.64, calls = 11),
            UsageDayDto(date = "2026-12-01", tokens = TokenTotalsDto(total = 45_000), cost = 1.05, calls = 18),
            UsageDayDto(date = "2026-12-03", tokens = TokenTotalsDto(total = 9_500), cost = 0.19, calls = 4),
            UsageDayDto(date = "2026-12-04", tokens = TokenTotalsDto(total = 64_000), cost = 1.42, calls = 24),
        ),
        models = listOf(
            ModelUsageDto(
                provider = "anthropic",
                model = "claude-sonnet-4",
                tokens = TokenTotalsDto(total = 218_000),
                cost = 4.25,
                calls = 96,
            ),
        ),
        projects = listOf(
            ProjectUsageDto(
                project = ".",
                tokens = TokenTotalsDto(total = 218_000),
                cost = 4.25,
                calls = 96,
            ),
        ),
    )

    private fun sampleDialogState(): ChatUiState = ChatUiState(
        loading = false,
        stats = StatsDto(
            tokens = JsonObject(
                mapOf(
                    "input" to JsonPrimitive(2_000),
                    "output" to JsonPrimitive(800),
                    "cacheRead" to JsonPrimitive(8_000),
                    "cacheWrite" to JsonPrimitive(0),
                    "total" to JsonPrimitive(10_800),
                ),
            ),
            cost = 0.12,
            contextUsage = ContextUsageDto(tokens = 24_000, contextWindow = 200_000, percent = 12.0),
        ),
        view = ViewDto(
            turns = listOf(TurnDto(timestamp = 5_000L, durationMs = 2_000L)),
            messages = listOf(
                JsonObject(
                    mapOf(
                        "role" to JsonPrimitive("assistant"),
                        "timestamp" to JsonPrimitive(4_500L),
                        "usage" to JsonObject(mapOf("output" to JsonPrimitive(160))),
                    ),
                ),
            ),
        ),
    )

    private fun readoutText(): String =
        composeRule.onNodeWithTag(HEATMAP_READOUT_TAG)
            .fetchSemanticsNode()
            .config[SemanticsProperties.Text]
            .joinToString("") { it.text }

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_360)
    fun usageScreen_lightEn360_heatmapDragToScrubUpdatesReadout() {
        composeRule.setContent {
            BangentPreviewSurface(darkTheme = false) {
                UsageContent(
                    state = UsageUiState(report = sampleReport(), root = "/workspace/bangent"),
                    onBack = {},
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithText("Usage").assertIsDisplayed()
        composeRule.onNodeWithText("Last 12 months").assertIsDisplayed()
        composeRule.onNodeWithText("80%").assertIsDisplayed()

        val initialReadout = readoutText()
        assertTrue("Expected initial readout to include 2026-12-04 tokens: $initialReadout", initialReadout.contains("64k"))

        composeRule.onRoot().captureRoboImage(previewFile("usage_light_en_360"))

        // Press-and-hold then drag horizontally and vertically across the newest visible weeks.
        composeRule.onNodeWithTag(HEATMAP_GRID_TAG).performTouchInput {
            down(Offset(width * 0.85f, height * 0.72f))
            advanceEventTime(viewConfiguration.longPressTimeoutMillis + 100L)
            moveTo(Offset(width * 0.40f, height * 0.72f))
            advanceEventTime(60L)
            moveTo(Offset(width * 0.40f, height * 0.15f))
            advanceEventTime(60L)
            up()
        }

        composeRule.waitForIdle()
        val scrubbedReadout = readoutText()
        assertNotEquals("Expected drag-to-scrub to move selection to another date", initialReadout, scrubbedReadout)
        assertTrue("Scrubbed readout should remain non-blank: $scrubbedReadout", scrubbedReadout.isNotBlank())
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.ZH_DARK_360)
    fun usageScreen_darkZh360_rendersLocalizedSummaryAndTables() {
        composeRule.setContent {
            BangentPreviewSurface(darkTheme = true) {
                UsageContent(
                    state = UsageUiState(report = sampleReport(), root = "/workspace/bangent"),
                    onBack = {},
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithText("用量").assertIsDisplayed()
        composeRule.onNodeWithText("近 12 个月").assertIsDisplayed()
        composeRule.onNodeWithText("缓存命中").assertIsDisplayed()
        composeRule.onNodeWithText("按模型").assertIsDisplayed()

        composeRule.onRoot().captureRoboImage(previewFile("usage_dark_zh_360"))
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_360)
    fun usageScreen_malformedAndEmptyDates_renderSafelyWithoutCrash() {
        val brokenReport = UsageReportDto(
            timeZone = "UTC",
            from = "",
            to = "not-a-date",
            total = UsageTotalsDto(),
            days = listOf(UsageDayDto(date = "2025-02-29", tokens = TokenTotalsDto(total = 50), cost = 0.0, calls = 1)),
        )
        composeRule.setContent {
            BangentPreviewSurface(darkTheme = false) {
                UsageContent(
                    state = UsageUiState(report = brokenReport, root = null),
                    onBack = {},
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithText("Usage").assertIsDisplayed()
        composeRule.onNodeWithText("No model calls in the last 12 months.").assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_360)
    fun sessionUsageDialog_lightEn360_displaysCompleteDiagnostics() {
        var dismissed = false
        composeRule.setContent {
            BangentPreviewSurface(darkTheme = false) {
                SessionUsageDialog(state = sampleDialogState(), onDismiss = { dismissed = true })
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithText("Context window").assertIsDisplayed()
        composeRule.onNodeWithText("12%").assertIsDisplayed()
        composeRule.onNodeWithText("Speed").assertIsDisplayed()
        composeRule.onNodeWithText("80 tok/s").assertIsDisplayed()
        composeRule.onNodeWithText("Cache hit").assertIsDisplayed()
        composeRule.onNodeWithText("80%").assertIsDisplayed()
        composeRule.onNodeWithText("Cache read").assertIsDisplayed()
        composeRule.onNodeWithText("8k").assertIsDisplayed()
        composeRule.onNodeWithText("Cache write").assertIsDisplayed()
        composeRule.onNodeWithText("Input").assertIsDisplayed()
        composeRule.onNodeWithText("2k").assertIsDisplayed()
        composeRule.onNodeWithText("Output").assertIsDisplayed()
        composeRule.onNodeWithText("800").assertIsDisplayed()
        composeRule.onNodeWithText("Cost").assertIsDisplayed()
        composeRule.onNodeWithText("$0.12").assertIsDisplayed()

        composeRule.onNode(isDialog()).captureRoboImage(previewFile("usage_dialog_light_en_360"))

        composeRule.onNodeWithText("Close").assertMinTouchHeight().performClick()
        assertTrue(dismissed)
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.ZH_DARK_360)
    fun sessionUsageDialog_darkZh360_displaysLocalizedDiagnostics() {
        composeRule.setContent {
            BangentPreviewSurface(darkTheme = true) {
                SessionUsageDialog(state = sampleDialogState(), onDismiss = {})
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithText("上下文窗口").assertIsDisplayed()
        composeRule.onNodeWithText("速度").assertIsDisplayed()
        composeRule.onNodeWithText("80 tok/s").assertIsDisplayed()
        composeRule.onNodeWithText("缓存命中").assertIsDisplayed()
        composeRule.onNodeWithText("缓存读取").assertIsDisplayed()
        composeRule.onNodeWithText("缓存写入").assertIsDisplayed()
        composeRule.onNodeWithText("输入").assertIsDisplayed()
        composeRule.onNodeWithText("输出").assertIsDisplayed()
        composeRule.onNodeWithText("费用").assertIsDisplayed()

        composeRule.onNode(isDialog()).captureRoboImage(previewFile("usage_dialog_dark_zh_360"))
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_360)
    fun sessionUsageDialog_emptyStats_rendersGracefulFallback() {
        composeRule.setContent {
            BangentPreviewSurface(darkTheme = false) {
                SessionUsageDialog(state = ChatUiState(loading = false, stats = null), onDismiss = {})
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithText("Context window").assertIsDisplayed()
        composeRule.onNodeWithText("No usage data yet.").assertIsDisplayed()
    }
}
