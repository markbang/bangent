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
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.LocalViewModelStoreOwner
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import dev.bangent.app.AppContainer
import dev.bangent.app.data.AppLanguage
import dev.bangent.app.data.AuthState
import dev.bangent.app.data.ThemeMode
import dev.bangent.app.data.localizedConfiguration
import dev.bangent.app.data.unwrapLocalized
import dev.bangent.app.data.withAppLanguage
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
fun LocalizedAppContent(
    language: AppLanguage,
    content: @Composable () -> Unit,
) {
    val baseContext = LocalContext.current.unwrapLocalized()
    val baseConfig = LocalConfiguration.current
    val effectiveConfig = remember(baseConfig, language) {
        localizedConfiguration(baseConfig, language)
    }
    val effectiveContext = remember(baseContext, effectiveConfig, language) {
        baseContext.withAppLanguage(language, baseConfig)
    }
    CompositionLocalProvider(
        LocalContext provides effectiveContext,
        LocalConfiguration provides effectiveConfig,
        LocalResources provides effectiveContext.resources,
        content = content,
    )
}

@Composable
fun AppRoot(container: AppContainer) {
    val auth by container.session.auth.collectAsStateWithLifecycle()
    val theme by container.theme.collectAsStateWithLifecycle()
    val language by container.language.collectAsStateWithLifecycle()
    val dark = when (theme.mode) {
        ThemeMode.System -> isSystemInDarkTheme()
        ThemeMode.Light -> false
        ThemeMode.Dark -> true
    }
    LocalizedAppContent(language = language) {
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
    val owner = remember(signedIn.api) { container.viewModelStoreOwner(signedIn.api) }
    CompositionLocalProvider(LocalViewModelStoreOwner provides owner) {
        MainNavigation(container, signedIn)
    }
}

@Composable
private fun MainNavigation(container: AppContainer, signedIn: AuthState.SignedIn) {
    val navController = rememberNavController()
    val openChat: (String) -> Unit = { id ->
        navController.navigate("chat/$id") { popUpTo(MainTab.Chats.route) }
    }
    val api = signedIn.api
    val sessions: SessionsViewModel = viewModel(factory = SessionsViewModel.Factory(container, api))
    val entry by navController.currentBackStackEntryAsState()
    val tab = MainTab.entries.firstOrNull { it.route == entry?.destination?.route }
    val focus = LocalFocusManager.current
    val keyboard = LocalSoftwareKeyboardController.current

    Scaffold(
        containerColor = Bangent.colors.paper,
        contentWindowInsets = WindowInsets(0, 0, 0, 0),
        bottomBar = {
            MainTabBar(selected = tab) { next ->
                if (tab == null || next == tab || navController.currentDestination?.route != tab.route) return@MainTabBar
                focus.clearFocus()
                keyboard?.hide()
                when (next) {
                    MainTab.Chats -> navController.popBackStack(MainTab.Chats.route, inclusive = false)
                    MainTab.Settings -> navController.navigate(next.route) { launchSingleTop = true }
                }
            }
        },
    ) { padding ->
        val tabContent = Modifier.fillMaxSize().padding(padding).consumeWindowInsets(padding)
        NavHost(
            navController = navController,
            startDestination = MainTab.Chats.route,
            modifier = Modifier.fillMaxSize(),
            enterTransition = { slideInHorizontally(Motion.spatial(IntOffset.VisibilityThreshold)) { it / 5 } + fadeIn(Motion.base()) },
            exitTransition = { slideOutHorizontally(Motion.spatial(IntOffset.VisibilityThreshold)) { -it / 10 } + fadeOut(Motion.fast()) },
            popEnterTransition = { slideInHorizontally(Motion.spatial(IntOffset.VisibilityThreshold)) { -it / 10 } + fadeIn(Motion.base()) },
            popExitTransition = { slideOutHorizontally(Motion.spatial(IntOffset.VisibilityThreshold)) { it / 5 } + fadeOut(Motion.fast()) },
        ) {
            composable(MainTab.Chats.route) {
                Box(tabContent) {
                    SessionsScreen(
                        viewModel = sessions,
                        onOpen = { navController.navigate("chat/$it") },
                        onUsage = { navController.navigate("usage") },
                    )
                }
            }
            composable(MainTab.Settings.route) {
                val settings: SettingsViewModel = viewModel(factory = SettingsViewModel.Factory(api))
                Box(tabContent) { SettingsScreen(container, settings, signedIn) }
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
                val chat: ChatViewModel = viewModel(
                    factory = ChatViewModel.Factory(
                        container = container,
                        api = api,
                        sessionId = sessionId,
                        onSessionArchived = sessions::applySessionArchiveUpdate,
                        onDeleteSession = sessions::delete,
                    ),
                )
                ChatScreen(
                    viewModel = chat,
                    onResultVisible = { resultId -> sessions.ackResult(sessionId, resultId) },
                    onBack = { navController.popBackStack() },
                    onOpen = openChat,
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
                FilesScreen(
                    viewModel = files,
                    onClose = { navController.popBackStack() },
                    onOpenChat = openChat,
                )
            }
        }
    }
}
