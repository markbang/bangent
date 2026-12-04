package dev.bangent.app

import android.app.Application
import androidx.lifecycle.ViewModelStore
import androidx.lifecycle.ViewModelStoreOwner
import dev.bangent.app.data.AccountSession
import dev.bangent.app.data.ApiClient
import dev.bangent.app.data.AppPreferences
import dev.bangent.app.data.AuthState
import dev.bangent.app.data.EncryptedAccountStore
import dev.bangent.app.data.ThemeMode
import dev.bangent.app.data.ThemePrefs
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

class BangentApp : Application() {
    lateinit var container: AppContainer

    override fun onCreate() {
        super.onCreate()
        container = AppContainer(this)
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
            owner?.clear()
            activeApi = api
        }
        return ScopedOwner().also { owner = it }
    }

    fun sync(state: AuthState) {
        val active = (state as? AuthState.SignedIn)?.api
        if (activeApi !== active) {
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
    private val accountStores = AccountViewModelStores()

    private val _theme = MutableStateFlow(preferences.themePrefs())
    val theme: StateFlow<ThemePrefs> = _theme.asStateFlow()

    private val _foreground = MutableStateFlow(true)
    val foreground: StateFlow<Boolean> = _foreground.asStateFlow()

    init {
        appScope.launch {
            session.auth.collect { accountStores.sync(it) }
        }
    }

    fun text(@androidx.annotation.StringRes id: Int, vararg args: Any): String = application.getString(id, *args)

    fun plural(@androidx.annotation.PluralsRes id: Int, count: Int): String = application.resources.getQuantityString(id, count, count)

    fun setThemeMode(mode: ThemeMode) {
        val next = _theme.value.copy(mode = mode)
        _theme.value = next
        preferences.saveTheme(next)
    }

    fun setForeground(active: Boolean) {
        _foreground.value = active
    }

    fun viewModelStoreOwner(api: ApiClient): ViewModelStoreOwner = accountStores.ownerFor(api)

    fun isActiveAccount(api: ApiClient): Boolean = session.isActive(api)
}
