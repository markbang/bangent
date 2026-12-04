package dev.bangent.app.ui

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.core.VisibilityThreshold
import androidx.compose.ui.unit.IntOffset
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
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModelStore
import androidx.lifecycle.ViewModelStoreOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.LocalViewModelStoreOwner
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import dev.bangent.app.AppContainer
import dev.bangent.app.data.AuthState
import dev.bangent.app.data.ThemeMode
import dev.bangent.app.ui.auth.AccountsScreen
import dev.bangent.app.ui.auth.LoginScreen
import dev.bangent.app.ui.chat.ChatScreen
import dev.bangent.app.ui.chat.ChatViewModel
import dev.bangent.app.ui.components.DotLattice
import dev.bangent.app.ui.components.BrandMark
import android.net.Uri
import dev.bangent.app.ui.connect.ConnectScreen
import dev.bangent.app.ui.files.FilesScreen
import dev.bangent.app.ui.files.FilesViewModel
import dev.bangent.app.ui.sessions.SessionsScreen
import dev.bangent.app.ui.sessions.SessionsViewModel
import dev.bangent.app.ui.settings.SettingsScreen
import dev.bangent.app.ui.settings.SettingsViewModel
import dev.bangent.app.ui.usage.UsageScreen
import dev.bangent.app.ui.usage.UsageViewModel
import dev.bangent.app.ui.theme.BangentTheme
import dev.bangent.app.ui.theme.Bangent
import dev.bangent.app.ui.theme.Motion
import dev.bangent.app.R
import androidx.compose.ui.res.stringResource

@Composable
fun AppRoot(container: AppContainer) {
    val auth by container.session.auth.collectAsStateWithLifecycle()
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
                contentKey = { if (it is AuthState.SignedIn) it.api else it::class },
                transitionSpec = { (fadeIn(Motion.base()) + scaleIn(Motion.spatial(), initialScale = 0.94f)) togetherWith fadeOut(Motion.fast()) },
                label = "auth",
            ) { state ->
                when (state) {
                    AuthState.Loading -> Splash()
                    is AuthState.Accounts -> AccountsScreen(container, state)
                    is AuthState.Server -> ConnectScreen(container, state)
                    is AuthState.Credentials -> LoginScreen(container, state)
                    is AuthState.SignedIn -> SignedInNavigation(container, state)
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
private fun SignedInNavigation(container: AppContainer, signedIn: AuthState.SignedIn) {
    val owner = remember(signedIn.api) {
        object : ViewModelStoreOwner { override val viewModelStore = ViewModelStore() }
    }
    DisposableEffect(owner) { onDispose { owner.viewModelStore.clear() } }
    CompositionLocalProvider(LocalViewModelStoreOwner provides owner) {
        MainNavigation(container, signedIn)
    }
}

@Composable
private fun MainNavigation(container: AppContainer, signedIn: AuthState.SignedIn) {
    val navController = rememberNavController()
    val api = signedIn.api
    val sessions: SessionsViewModel = viewModel(factory = SessionsViewModel.Factory(api))

    NavHost(
        navController = navController,
        startDestination = "sessions",
        enterTransition = { slideInHorizontally(Motion.spatial(IntOffset.VisibilityThreshold)) { it / 5 } + fadeIn(Motion.base()) },
        exitTransition = { slideOutHorizontally(Motion.spatial(IntOffset.VisibilityThreshold)) { -it / 10 } + fadeOut(Motion.fast()) },
        popEnterTransition = { slideInHorizontally(Motion.spatial(IntOffset.VisibilityThreshold)) { -it / 10 } + fadeIn(Motion.base()) },
        popExitTransition = { slideOutHorizontally(Motion.spatial(IntOffset.VisibilityThreshold)) { it / 5 } + fadeOut(Motion.fast()) },
    ) {
        composable("sessions") {
            SessionsScreen(
                viewModel = sessions,
                onOpen = { navController.navigate("chat/$it") },
                onSettings = { navController.navigate("settings") },
                onUsage = { navController.navigate("usage") },
            )
        }
        composable("settings") {
            val settings: SettingsViewModel = viewModel(factory = SettingsViewModel.Factory(api))
            SettingsScreen(container, settings, signedIn, onBack = { navController.popBackStack() })
        }
        composable("usage") {
            val usage: UsageViewModel = viewModel(factory = UsageViewModel.Factory(api))
            UsageScreen(usage, onBack = { navController.popBackStack() })
        }
        composable(
            route = "chat/{sessionId}",
            arguments = listOf(navArgument("sessionId") { type = NavType.StringType }),
        ) { entry ->
            val sessionId = entry.arguments?.getString("sessionId") ?: return@composable
            val chat: ChatViewModel = viewModel(factory = ChatViewModel.Factory(container, api, sessionId))
            ChatScreen(
                viewModel = chat,
                onBack = { navController.popBackStack() },
                onOpen = { navController.navigate("chat/$it") { popUpTo("sessions") } },
                onFiles = { path -> navController.navigate("chat/$sessionId/files" + (path?.let { "?path=" + Uri.encode(it) } ?: "")) },
            )
        }
        composable(
            route = "chat/{sessionId}/files?path={path}",
            arguments = listOf(
                navArgument("sessionId") { type = NavType.StringType },
                navArgument("path") { type = NavType.StringType; nullable = true; defaultValue = null },
            ),
        ) { entry ->
            val sessionId = entry.arguments?.getString("sessionId") ?: return@composable
            val path = entry.arguments?.getString("path")
            val files: FilesViewModel = viewModel(factory = FilesViewModel.Factory(api, sessionId, path))
            FilesScreen(viewModel = files, onClose = { navController.popBackStack() })
        }
    }
}
