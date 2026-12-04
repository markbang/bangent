package dev.bangent.app

import android.app.Application
import dev.bangent.app.data.AccountSession
import dev.bangent.app.data.AppPreferences
import dev.bangent.app.data.EncryptedAccountStore
import dev.bangent.app.data.ThemeMode
import dev.bangent.app.data.ThemePrefs
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

class BangentApp : Application() {
    lateinit var container: AppContainer

    override fun onCreate() {
        super.onCreate()
        container = AppContainer(this)
    }
}

class AppContainer(private val application: Application) {
    private val preferences = AppPreferences(application)
    val appScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    internal val session = AccountSession(EncryptedAccountStore(application, preferences), appScope)

    private val _theme = MutableStateFlow(preferences.themePrefs())
    val theme: StateFlow<ThemePrefs> = _theme.asStateFlow()

    fun text(@androidx.annotation.StringRes id: Int, vararg args: Any): String = application.getString(id, *args)

    fun plural(@androidx.annotation.PluralsRes id: Int, count: Int): String = application.resources.getQuantityString(id, count, count)

    fun setThemeMode(mode: ThemeMode) {
        val next = _theme.value.copy(mode = mode)
        _theme.value = next
        preferences.saveTheme(next)
    }
}
