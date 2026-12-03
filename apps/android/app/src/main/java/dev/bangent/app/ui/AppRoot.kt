package dev.bangent.app.ui

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import dev.bangent.app.AppContainer
import dev.bangent.app.data.AuthState
import dev.bangent.app.data.ThemeMode
import dev.bangent.app.ui.auth.LoginScreen
import dev.bangent.app.ui.chat.ChatScreen
import dev.bangent.app.ui.chat.ChatViewModel
import dev.bangent.app.ui.components.DotLattice
import dev.bangent.app.ui.components.BrandMark
import dev.bangent.app.ui.connect.ConnectScreen
import dev.bangent.app.ui.sessions.SessionsScreen
import dev.bangent.app.ui.sessions.SessionsViewModel
import dev.bangent.app.ui.settings.SettingsSheet
import dev.bangent.app.ui.theme.BangentTheme
import dev.bangent.app.ui.theme.Bangent
import dev.bangent.app.ui.theme.Motion
import dev.bangent.app.R
import androidx.compose.ui.res.stringResource

@Composable
fun AppRoot(container: AppContainer) {
    val auth by container.auth.collectAsStateWithLifecycle()
    val theme by container.theme.collectAsStateWithLifecycle()
    val dark = when (theme.mode) {
        ThemeMode.System -> isSystemInDarkTheme()
        ThemeMode.Light -> false
        ThemeMode.Dark -> true
    }
    BangentTheme(darkTheme = dark) {
        Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
            AnimatedContent(
                targetState = auth,
                contentKey = { it::class },
                transitionSpec = { fadeIn(Motion.base()) togetherWith fadeOut(Motion.base()) },
                label = "auth",
            ) { state ->
                when (state) {
                    AuthState.Loading -> Splash()
                    is AuthState.Server -> ConnectScreen(container, state)
                    is AuthState.Credentials -> LoginScreen(container, state)
                    is AuthState.SignedIn -> MainNavigation(container, state)
                }
            }
        }
    }
}

@Composable
private fun Splash() {
    Box(Modifier.fillMaxSize().safeDrawingPadding(), contentAlignment = Alignment.Center) {
        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(24.dp)) {
            BrandMark(size = 48.dp)
            DotLattice(size = 20.dp, color = Bangent.colors.ink2, label = stringResource(R.string.working))
        }
    }
}

@Composable
private fun MainNavigation(container: AppContainer, signedIn: AuthState.SignedIn) {
    val navController = rememberNavController()
    val sessions: SessionsViewModel = viewModel(factory = SessionsViewModel.Factory(container))
    var settings by remember { mutableStateOf(false) }

    NavHost(navController = navController, startDestination = "sessions") {
        composable("sessions") {
            SessionsScreen(
                viewModel = sessions,
                onOpen = { navController.navigate("chat/$it") },
                onSettings = { settings = true },
            )
        }
        composable(
            route = "chat/{sessionId}",
            arguments = listOf(navArgument("sessionId") { type = NavType.StringType }),
        ) { entry ->
            val sessionId = entry.arguments?.getString("sessionId") ?: return@composable
            val chat: ChatViewModel = viewModel(factory = ChatViewModel.Factory(container, sessionId))
            ChatScreen(viewModel = chat, onBack = { navController.popBackStack() })
        }
    }

    if (settings) {
        SettingsSheet(container = container, signedIn = signedIn, onDismiss = { settings = false })
    }
}
