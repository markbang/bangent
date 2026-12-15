package dev.bangent.app

import android.app.Application
import android.content.res.Configuration
import android.content.res.Resources
import androidx.lifecycle.ViewModelStore
import androidx.lifecycle.ViewModelStoreOwner
import dev.bangent.app.data.AccountSession
import dev.bangent.app.data.ApiClient
import dev.bangent.app.data.AppLanguage
import dev.bangent.app.data.AppPreferences
import dev.bangent.app.data.AuthState
import dev.bangent.app.data.EncryptedAccountStore
import dev.bangent.app.data.ReadingPositions
import dev.bangent.app.data.ThemeMode
import dev.bangent.app.data.ThemePrefs
import dev.bangent.app.data.localizedConfiguration
import dev.bangent.app.data.primaryLocale
import dev.bangent.app.ui.chat.MarkdownShare
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import java.util.Locale

class BangentApp : Application() {
    lateinit var container: AppContainer

    override fun onCreate() {
        super.onCreate()
        container = AppContainer(this)
        container.appScope.launch(Dispatchers.IO) { MarkdownShare.prune(cacheDir) }
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        if (::container.isInitialized) {
            container.onSystemConfigurationChanged()
        }
    }
}

/**
 * Keeps the active account's [ViewModelStore] in the application container so configuration
 * changes and Activity recreations preserve ViewModels, while signing out or switching accounts
 * clears the previous account's store immediately.
 */
internal class AccountViewModelStores {
    private var activeApi: ApiClient? = null
    private var owner: ScopedOwner? = null

    fun ownerFor(api: ApiClient): ViewModelStoreOwner {
        if (activeApi === api) {
            owner?.let { return it }
        } else {
            activeApi?.firstPromptDrafts?.clear()
            owner?.clear()
            activeApi = api
        }
        return ScopedOwner().also { owner = it }
    }

    fun sync(state: AuthState) {
        val active = (state as? AuthState.SignedIn)?.api
        if (activeApi !== active) {
            activeApi?.firstPromptDrafts?.clear()
            owner?.clear()
            owner = null
            activeApi = active
        }
    }

    private class ScopedOwner : ViewModelStoreOwner {
        override val viewModelStore: ViewModelStore = ViewModelStore()
        fun clear() = viewModelStore.clear()
    }
}

class AppContainer(private val application: Application) {
    private val preferences = AppPreferences(application)
    val appScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    internal val session = AccountSession(EncryptedAccountStore(application, preferences), appScope)
    internal val readingPositions = ReadingPositions(application)
    private val accountStores = AccountViewModelStores()

    private val _theme = MutableStateFlow(preferences.themePrefs())
    val theme: StateFlow<ThemePrefs> = _theme.asStateFlow()

    private val _language = MutableStateFlow(preferences.appLanguage())
    val language: StateFlow<AppLanguage> = _language.asStateFlow()

    private val _foreground = MutableStateFlow(true)
    val foreground: StateFlow<Boolean> = _foreground.asStateFlow()

    init {
        applyDefaultLocale(_language.value)
        appScope.launch {
            session.auth.collect { accountStores.sync(it) }
        }
    }

    private fun applyDefaultLocale(language: AppLanguage) {
        Locale.setDefault(language.toLocale() ?: application.resources.configuration.primaryLocale())
    }

    private fun localizedResources(): Resources {
        val current = _language.value
        if (current == AppLanguage.System) return application.resources
        val config = localizedConfiguration(application.resources.configuration, current)
        return application.createConfigurationContext(config).resources
    }

    fun text(@androidx.annotation.StringRes id: Int, vararg args: Any): String =
        if (args.isEmpty()) localizedResources().getString(id) else localizedResources().getString(id, *args)

    fun plural(@androidx.annotation.PluralsRes id: Int, count: Int): String =
        localizedResources().getQuantityString(id, count, count)

    fun setThemeMode(mode: ThemeMode) {
        val next = _theme.value.copy(mode = mode)
        _theme.value = next
        preferences.saveTheme(next)
    }

    fun setLanguage(language: AppLanguage) {
        _language.value = language
        preferences.saveLanguage(language)
        applyDefaultLocale(language)
    }

    fun onSystemConfigurationChanged() {
        if (_language.value == AppLanguage.System) {
            applyDefaultLocale(AppLanguage.System)
        }
    }

    fun setForeground(active: Boolean) {
        _foreground.value = active
    }

    fun viewModelStoreOwner(api: ApiClient): ViewModelStoreOwner = accountStores.ownerFor(api)

    fun isActiveAccount(api: ApiClient): Boolean = session.isActive(api)
}
