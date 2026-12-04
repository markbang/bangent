package dev.bangent.app.ui.settings

import android.app.Application
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import com.github.takahirom.roborazzi.captureRoboImage
import dev.bangent.app.data.ApiClient
import dev.bangent.app.data.AuthState
import dev.bangent.app.data.ExtensionDto
import dev.bangent.app.data.ModelDto
import dev.bangent.app.data.SettingsDto
import dev.bangent.app.data.ThemeMode
import dev.bangent.app.ui.BangentPreviewSurface
import dev.bangent.app.ui.DeviceQualifiers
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
        composeRule.onNodeWithText("跟随系统").assertIsDisplayed()
        composeRule.onNodeWithText("浅色").assertIsDisplayed()
        composeRule.onNodeWithText("深色").assertIsDisplayed()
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
        composeRule.onNodeWithText("System").assertIsDisplayed()
        composeRule.onNodeWithText("Light").assertIsDisplayed()
        composeRule.onNodeWithText("Dark").assertIsDisplayed()
        composeRule.onNodeWithText("Default model").assertIsDisplayed()
        composeRule.onNodeWithText("Pi extensions").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("@bangent/pi-tools").performScrollTo().assertIsDisplayed()

        composeRule.onRoot().captureRoboImage(previewFile("settings_dark_en_412"))

        composeRule.onNodeWithText("Remove").performScrollTo().assertMinTouchHeight().performClick()
        assertEquals("@bangent/pi-tools", removedExtension)
    }
}
