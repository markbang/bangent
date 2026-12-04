package dev.bangent.app.ui.settings

import android.app.Application
import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.test.core.app.ApplicationProvider
import com.github.takahirom.roborazzi.captureRoboImage
import dev.bangent.app.data.ApiClient
import dev.bangent.app.data.AppLanguage
import dev.bangent.app.data.AppPreferences
import dev.bangent.app.data.AuthState
import dev.bangent.app.data.DiagnosticsAgentDto
import dev.bangent.app.data.DiagnosticsModelDto
import dev.bangent.app.data.DiagnosticsReportDto
import dev.bangent.app.data.DiagnosticsSandboxDto
import dev.bangent.app.data.DiagnosticsServerDto
import dev.bangent.app.data.ExtensionDto
import dev.bangent.app.data.ModelDto
import dev.bangent.app.data.SettingsDto
import dev.bangent.app.data.ThemeMode
import dev.bangent.app.ui.BangentPreviewSurface
import dev.bangent.app.ui.DeviceQualifiers
import dev.bangent.app.ui.LocalizedAppContent
import dev.bangent.app.ui.assertMinTouchHeight
import dev.bangent.app.ui.assertMinTouchTarget
import dev.bangent.app.ui.previewFile
import dev.bangent.app.ui.theme.Bangent
import dev.bangent.app.ui.theme.BangentColors
import dev.bangent.app.ui.theme.DarkTokens
import dev.bangent.app.ui.theme.LightTokens
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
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
class SettingsScreenUiTest {
    @get:Rule
    val composeRule = createComposeRule()

    private fun signedIn(): AuthState.SignedIn {
        val http = OkHttpClient()
        val api = ApiClient("https://pi.home.lan/".toHttpUrl(), http, http, { null }) {}
        return AuthState.SignedIn("https://pi.home.lan", "owner@example.com", api)
    }

    private fun sampleState(): SettingsUiState = SettingsUiState(
        settings = SettingsDto(
            status = "ready",
            model = "anthropic/claude-sonnet-4",
            models = listOf(
                ModelDto(provider = "anthropic", id = "claude-sonnet-4", name = "Claude Sonnet 4"),
                ModelDto(provider = "openai", id = "gpt-5", name = "GPT-5"),
            ),
            agentDir = "/data/agent",
        ),
        extensions = listOf(
            ExtensionDto(name = "@bangent/pi-tools", version = "1.2.0"),
        ),
    )

    @Test
    @Config(qualifiers = DeviceQualifiers.ZH_LIGHT_412)
    fun settingsScreen_lightZh412_tokensAndThemeSelection() {
        var observedColors: BangentColors? = null
        var chosenMode: ThemeMode? = null
        var addedExtension: String? = null

        composeRule.setContent {
            BangentPreviewSurface(darkTheme = false) {
                observedColors = Bangent.colors
                SettingsContent(
                    signedIn = signedIn(),
                    mode = ThemeMode.Light,
                    state = sampleState(),
                    onBack = {},
                    onMode = { chosenMode = it },
                    onModel = {},
                    onAddExtension = { name, onDone ->
                        addedExtension = name
                        onDone()
                    },
                    onRemoveExtension = {},
                    onSignOut = {},
                    onAccounts = {},
                )
            }
        }

        assertEquals(LightTokens, observedColors)
        composeRule.onNodeWithText("设置").assertIsDisplayed()
        composeRule.onNodeWithText("外观").assertIsDisplayed()
        composeRule.onNodeWithText("语言").assertIsDisplayed()
        val systemOptions = composeRule.onAllNodesWithText("跟随系统")
        systemOptions.assertCountEquals(2)
        systemOptions[0].assertIsDisplayed().assertMinTouchHeight()
        systemOptions[1].assertIsDisplayed().assertMinTouchHeight()
        composeRule.onNodeWithText("浅色").assertIsDisplayed().assertMinTouchHeight()
        composeRule.onNodeWithText("深色").assertIsDisplayed().assertMinTouchHeight()
        composeRule.onNodeWithText("English").assertIsDisplayed().assertMinTouchHeight()
        composeRule.onNodeWithText("简体中文").assertIsDisplayed().assertMinTouchHeight()
        composeRule.onNodeWithText("默认模型").assertIsDisplayed()
        composeRule.onNodeWithText("Claude Sonnet 4").assertIsDisplayed()
        composeRule.onNodeWithContentDescription("返回").assertMinTouchTarget()
        composeRule.onNodeWithText("退出登录").assertMinTouchHeight()

        composeRule.onRoot().captureRoboImage(previewFile("settings_light_zh_412"))

        composeRule.onNodeWithText("深色").performClick()
        assertEquals(ThemeMode.Dark, chosenMode)

        composeRule.onNodeWithText("安装扩展").performScrollTo().assertIsNotEnabled().assertMinTouchHeight()
        composeRule.onNode(hasSetTextAction()).performScrollTo().performTextInput("@bangent/pi-browser")
        composeRule.onNodeWithText("安装扩展").assertIsEnabled().performClick()
        assertEquals("@bangent/pi-browser", addedExtension)
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_DARK_412)
    fun settingsScreen_darkEn412_tokensAndExtensionRemoval() {
        var observedColors: BangentColors? = null
        var removedExtension: String? = null

        composeRule.setContent {
            BangentPreviewSurface(darkTheme = true) {
                observedColors = Bangent.colors
                SettingsContent(
                    signedIn = signedIn(),
                    mode = ThemeMode.Dark,
                    state = sampleState(),
                    onBack = {},
                    onMode = {},
                    onModel = {},
                    onAddExtension = { _, _ -> },
                    onRemoveExtension = { removedExtension = it },
                    onSignOut = {},
                    onAccounts = {},
                )
            }
        }

        assertEquals(DarkTokens, observedColors)
        composeRule.onNodeWithText("Settings").assertIsDisplayed()
        composeRule.onNodeWithText("Appearance").assertIsDisplayed()
        composeRule.onNodeWithText("Language").assertIsDisplayed()
        val systemOptions = composeRule.onAllNodesWithText("System")
        systemOptions.assertCountEquals(2)
        systemOptions[0].assertIsDisplayed().assertMinTouchHeight()
        systemOptions[1].assertIsDisplayed().assertMinTouchHeight()
        composeRule.onNodeWithText("Light").assertIsDisplayed().assertMinTouchHeight()
        composeRule.onNodeWithText("Dark").assertIsDisplayed().assertMinTouchHeight()
        composeRule.onNodeWithText("English").assertIsDisplayed().assertMinTouchHeight()
        composeRule.onNodeWithText("简体中文").assertIsDisplayed().assertMinTouchHeight()
        composeRule.onNodeWithText("Default model").assertIsDisplayed()
        composeRule.onNodeWithText("Pi extensions").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("@bangent/pi-tools").performScrollTo().assertIsDisplayed()

        composeRule.onRoot().captureRoboImage(previewFile("settings_dark_en_412"))

        composeRule.onNodeWithText("Remove").performScrollTo().assertMinTouchHeight().performClick()
        assertEquals("@bangent/pi-tools", removedExtension)
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_360)
    fun settingsScreen_inAppLanguageSwitch_updatesImmediatelyAndPersists() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        context.getSharedPreferences("bangent", Context.MODE_PRIVATE).edit().clear().commit()
        val prefs = AppPreferences(context)
        var language by mutableStateOf(AppLanguage.System)

        composeRule.setContent {
            LocalizedAppContent(language = language) {
                BangentPreviewSurface(darkTheme = false) {
                    SettingsContent(
                        signedIn = signedIn(),
                        mode = ThemeMode.System,
                        language = language,
                        state = sampleState(),
                        onBack = {},
                        onMode = {},
                        onLanguage = { next ->
                            language = next
                            prefs.saveLanguage(next)
                        },
                        onModel = {},
                        onAddExtension = { _, _ -> },
                        onRemoveExtension = {},
                        onSignOut = {},
                        onAccounts = {},
                    )
                }
            }
        }

        composeRule.onNodeWithText("Settings").assertIsDisplayed()
        composeRule.onNodeWithText("Language").assertIsDisplayed()
        composeRule.onRoot().captureRoboImage(previewFile("settings_language_light_en_360"))

        composeRule.onNodeWithText("简体中文").performClick()
        composeRule.waitForIdle()
        assertEquals(AppLanguage.Chinese, prefs.appLanguage())
        composeRule.onNodeWithText("设置").assertIsDisplayed()
        composeRule.onNodeWithText("语言").assertIsDisplayed()
        composeRule.onRoot().captureRoboImage(previewFile("settings_language_light_zh_360"))

        composeRule.onNodeWithText("English").performClick()
        composeRule.waitForIdle()
        assertEquals(AppLanguage.English, prefs.appLanguage())
        composeRule.onNodeWithText("Settings").assertIsDisplayed()
        composeRule.onNodeWithText("Language").assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_360)
    fun settingsScreen_diagnosticsHealthy_lightEn360() {
        var runClicks = 0
        composeRule.setContent {
            BangentPreviewSurface(darkTheme = false) {
                SettingsContent(
                    signedIn = signedIn(),
                    mode = ThemeMode.Light,
                    state = sampleState().copy(diagnostics = healthyDiagnostics()),
                    onBack = {},
                    onMode = {},
                    onModel = {},
                    onAddExtension = { _, _ -> },
                    onRemoveExtension = {},
                    onSignOut = {},
                    onAccounts = {},
                    onRunDiagnostics = { runClicks++ },
                )
            }
        }

        composeRule.onNodeWithTag(DIAGNOSTICS_RUN_TAG).performScrollTo().assertIsDisplayed().assertMinTouchHeight().assertIsEnabled()
        composeRule.onNodeWithText("Connectivity diagnostics").assertIsDisplayed()
        composeRule.onNodeWithText("Check again").assertIsDisplayed()
        composeRule.onNodeWithTag(DIAGNOSTICS_CHECKED_AT_TAG).assertIsDisplayed()
        composeRule.onNodeWithTag("diagnostics_row_server").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithTag("diagnostics_row_agent").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithTag("diagnostics_row_sandbox").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithTag("diagnostics_row_model").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("Remote · 8 ms").assertIsDisplayed()
        composeRule.onNodeWithText("anthropic/claude-sonnet-4").assertIsDisplayed()

        composeRule.onRoot().captureRoboImage(previewFile("settings_diagnostics_light_en_360"))

        composeRule.onNodeWithTag(DIAGNOSTICS_RUN_TAG).performScrollTo().performClick()
        assertEquals(1, runClicks)
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_DARK_360)
    fun settingsScreen_diagnosticsDegradedAndError_darkEn360() {
        composeRule.setContent {
            BangentPreviewSurface(darkTheme = true) {
                SettingsContent(
                    signedIn = signedIn(),
                    mode = ThemeMode.Dark,
                    state = sampleState().copy(
                        diagnostics = degradedDiagnostics(),
                        diagnosticsError = DiagnosticsError.Unreachable,
                    ),
                    onBack = {},
                    onMode = {},
                    onModel = {},
                    onAddExtension = { _, _ -> },
                    onRemoveExtension = {},
                    onSignOut = {},
                    onAccounts = {},
                )
            }
        }

        composeRule.onNodeWithTag(DIAGNOSTICS_RUN_TAG).performScrollTo().assertIsDisplayed().assertMinTouchHeight()
        composeRule.onNodeWithTag(DIAGNOSTICS_ERROR_TAG).performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("Could not reach the server.").assertIsDisplayed()
        composeRule.onNodeWithTag("diagnostics_row_sandbox").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("Remote · Timed out · 2500 ms").assertIsDisplayed()
        composeRule.onNodeWithTag("diagnostics_row_model").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("Pi unavailable").assertIsDisplayed()

        composeRule.onRoot().captureRoboImage(previewFile("settings_diagnostics_dark_en_360"))
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.ZH_LIGHT_360)
    fun settingsScreen_diagnosticsHealthy_lightZh360() {
        composeRule.setContent {
            BangentPreviewSurface(darkTheme = false) {
                SettingsContent(
                    signedIn = signedIn(),
                    mode = ThemeMode.Light,
                    state = sampleState().copy(diagnostics = healthyDiagnostics()),
                    onBack = {},
                    onMode = {},
                    onModel = {},
                    onAddExtension = { _, _ -> },
                    onRemoveExtension = {},
                    onSignOut = {},
                    onAccounts = {},
                )
            }
        }

        composeRule.onNodeWithTag(DIAGNOSTICS_RUN_TAG).performScrollTo().assertIsDisplayed().assertMinTouchHeight()
        composeRule.onNodeWithText("连接诊断").assertIsDisplayed()
        composeRule.onNodeWithText("重新检查").assertIsDisplayed()
        composeRule.onNodeWithTag("diagnostics_row_sandbox").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("远端模式 · 8 ms").assertIsDisplayed()
        composeRule.onNodeWithTag("diagnostics_row_model").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("就绪").assertIsDisplayed()

        composeRule.onRoot().captureRoboImage(previewFile("settings_diagnostics_light_zh_360"))
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.ZH_DARK_360)
    fun settingsScreen_diagnosticsDegradedAndError_darkZh360() {
        composeRule.setContent {
            BangentPreviewSurface(darkTheme = true) {
                SettingsContent(
                    signedIn = signedIn(),
                    mode = ThemeMode.Dark,
                    state = sampleState().copy(
                        diagnostics = degradedDiagnostics(),
                        diagnosticsError = DiagnosticsError.Failed,
                    ),
                    onBack = {},
                    onMode = {},
                    onModel = {},
                    onAddExtension = { _, _ -> },
                    onRemoveExtension = {},
                    onSignOut = {},
                    onAccounts = {},
                )
            }
        }

        composeRule.onNodeWithTag(DIAGNOSTICS_RUN_TAG).performScrollTo().assertIsDisplayed().assertMinTouchHeight().assertIsEnabled()
        composeRule.onNodeWithText("重新检查").assertIsDisplayed()
        composeRule.onNodeWithText("无法完成连接诊断。").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithTag("diagnostics_row_sandbox").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("远端模式 · 请求超时 · 2500 ms").assertIsDisplayed()
        composeRule.onNodeWithTag("diagnostics_row_model").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("Pi 不可用").assertIsDisplayed()

        composeRule.onRoot().captureRoboImage(previewFile("settings_diagnostics_dark_zh_360"))
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.ZH_DARK_360)
    fun settingsScreen_diagnosticsBusy_disablesButtonAndAdvancesDotLattice() {
        composeRule.mainClock.autoAdvance = false
        composeRule.setContent {
            BangentPreviewSurface(darkTheme = true) {
                SettingsContent(
                    signedIn = signedIn(),
                    mode = ThemeMode.Dark,
                    state = sampleState().copy(diagnosticsBusy = true),
                    onBack = {},
                    onMode = {},
                    onModel = {},
                    onAddExtension = { _, _ -> },
                    onRemoveExtension = {},
                    onSignOut = {},
                    onAccounts = {},
                )
            }
        }

        composeRule.mainClock.advanceTimeBy(16)
        composeRule.onNodeWithTag(DIAGNOSTICS_RUN_TAG).performScrollTo()
        composeRule.mainClock.advanceTimeBy(32)
        composeRule.onNodeWithTag(DIAGNOSTICS_RUN_TAG).assertIsDisplayed().assertMinTouchHeight().assertIsNotEnabled()
        composeRule.onNodeWithText("正在检查…").assertIsDisplayed()
    }

    private fun healthyDiagnostics(): DiagnosticsReportDto = DiagnosticsReportDto(
        checkedAt = 1_733_331_234_567L,
        server = DiagnosticsServerDto(status = "ok", latencyMs = 1L, code = "ready"),
        agent = DiagnosticsAgentDto(status = "ok", latencyMs = 12L, code = "ready"),
        sandbox = DiagnosticsSandboxDto(status = "ok", mode = "remote", latencyMs = 8L, code = "remote"),
        model = DiagnosticsModelDto(status = "ready", provider = "anthropic", model = "claude-sonnet-4", code = "ready"),
    )

    private fun degradedDiagnostics(): DiagnosticsReportDto = DiagnosticsReportDto(
        checkedAt = 1_733_331_234_567L,
        server = DiagnosticsServerDto(status = "ok", latencyMs = 2L, code = "ready"),
        agent = DiagnosticsAgentDto(status = "needs-setup", latencyMs = 14L, code = "needs-setup"),
        sandbox = DiagnosticsSandboxDto(status = "unreachable", mode = "remote", latencyMs = 2500L, code = "timeout"),
        model = DiagnosticsModelDto(status = "unavailable", provider = null, model = null, code = "pi-unavailable"),
    )
}
