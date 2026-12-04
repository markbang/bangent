package dev.bangent.app.ui.auth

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
import androidx.compose.ui.test.performTextInput
import com.github.takahirom.roborazzi.captureRoboImage
import dev.bangent.app.data.AppFailure
import dev.bangent.app.data.AuthState
import dev.bangent.app.ui.BangentPreviewSurface
import dev.bangent.app.ui.DeviceQualifiers
import dev.bangent.app.ui.assertMinTouchHeight
import dev.bangent.app.ui.assertMinTouchTarget
import dev.bangent.app.ui.connect.ConnectContent
import dev.bangent.app.ui.previewFile
import org.junit.Assert.assertEquals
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
class AuthScreensUiTest {
    @get:Rule
    val composeRule = createComposeRule()

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_412)
    fun connectScreen_lightEn412_inputValidationAndSubmit() {
        var submittedUrl: String? = null
        composeRule.setContent {
            BangentPreviewSurface(darkTheme = false) {
                ConnectContent(
                    state = AuthState.Server(baseUrl = ""),
                    onConnect = { submittedUrl = it },
                )
            }
        }

        composeRule.onNodeWithText("Your agent, your server").assertIsDisplayed()
        composeRule.onNodeWithText("Connect")
            .assertIsNotEnabled()
            .assertMinTouchHeight()

        composeRule.onNode(hasSetTextAction()).performTextInput("https://pi.home.lan:3000")
        composeRule.onNodeWithText("Connect").assertIsEnabled()

        composeRule.onRoot().captureRoboImage(previewFile("connect_light_en_412"))

        composeRule.onNodeWithText("Connect").performClick()
        assertEquals("https://pi.home.lan:3000", submittedUrl)
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.ZH_DARK_360)
    fun connectScreen_darkZh360_displaysUnreachableError() {
        composeRule.setContent {
            BangentPreviewSurface(darkTheme = true) {
                ConnectContent(
                    state = AuthState.Server(
                        baseUrl = "http://192.168.1.20:3000",
                        error = AppFailure.Unreachable,
                    ),
                    onConnect = {},
                )
            }
        }

        composeRule.onNodeWithText("你的智能体，你的服务器").assertIsDisplayed()
        composeRule.onNodeWithText("连接不上服务器，请检查地址和网络。").assertIsDisplayed()
        composeRule.onNodeWithText("连接")
            .assertIsEnabled()
            .assertMinTouchHeight()

        composeRule.onRoot().captureRoboImage(previewFile("connect_dark_zh_360"))
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.EN_LIGHT_412)
    fun loginScreen_lightEn412_formInteractionAndPasswordToggle() {
        var submitted: Pair<String, String>? = null
        var changedServer = false
        composeRule.setContent {
            BangentPreviewSurface(darkTheme = false) {
                LoginContent(
                    state = AuthState.Credentials(
                        baseUrl = "https://pi.home.lan",
                        setupRequired = false,
                        email = "owner@example.com",
                    ),
                    onSubmit = { email, password -> submitted = email to password },
                    onChangeServer = { changedServer = true },
                )
            }
        }

        composeRule.onNodeWithText("Welcome back").assertIsDisplayed()
        composeRule.onNodeWithText("Sign in")
            .assertIsNotEnabled()
            .assertMinTouchHeight()
        composeRule.onNodeWithContentDescription("Show password")
            .assertMinTouchTarget()
            .performClick()
        composeRule.onNodeWithContentDescription("Hide password").assertIsDisplayed()

        composeRule.onAllNodes(hasSetTextAction())[1].performTextInput("correct-horse-battery")
        composeRule.onNodeWithText("Sign in").assertIsEnabled()

        composeRule.onRoot().captureRoboImage(previewFile("login_light_en_412"))

        composeRule.onNodeWithText("Sign in").performClick()
        assertEquals("owner@example.com" to "correct-horse-battery", submitted)

        composeRule.onNodeWithText("Change server").assertMinTouchHeight().performClick()
        assertTrue(changedServer)
    }

    @Test
    @Config(qualifiers = DeviceQualifiers.ZH_DARK_412)
    fun loginScreen_darkZh412_errorState() {
        composeRule.setContent {
            BangentPreviewSurface(darkTheme = true) {
                LoginContent(
                    state = AuthState.Credentials(
                        baseUrl = "https://pi.home.lan",
                        setupRequired = false,
                        email = "owner@example.com",
                        error = AppFailure.Http(
                            status = 401,
                            code = "invalid-credentials",
                            serverMessage = "Invalid credentials",
                        ),
                    ),
                    onSubmit = { _, _ -> },
                    onChangeServer = {},
                )
            }
        }

        composeRule.onNodeWithText("欢迎回来").assertIsDisplayed()
        composeRule.onNodeWithText("邮箱或密码不正确。").assertIsDisplayed()
        composeRule.onNodeWithText("登录").assertIsNotEnabled().assertMinTouchHeight()

        composeRule.onRoot().captureRoboImage(previewFile("login_dark_zh_412"))
    }
}
