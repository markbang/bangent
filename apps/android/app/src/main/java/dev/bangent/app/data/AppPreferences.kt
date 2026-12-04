package dev.bangent.app.data

import android.content.Context
import kotlinx.serialization.json.Json

class AppPreferences(context: Context) {
    private val prefs = context.getSharedPreferences("bangent", Context.MODE_PRIVATE)

    internal fun legacyAccounts(): SavedAccounts {
        val raw = prefs.getString(KEY_INSTANCE_URL, "").orEmpty()
        val origin = runCatching { originOf(normalizeInstanceUrl(raw)) }.getOrNull() ?: return SavedAccounts()
        val email = prefs.getString(KEY_EMAIL, "").orEmpty()
        val cookies = runCatching {
            json.decodeFromString<CookieState>(prefs.getString(KEY_COOKIES, "").orEmpty()).cookies
        }.getOrDefault(emptyList())
        return if (email.isBlank()) SavedAccounts()
        else SavedAccounts(activeOrigin = origin, entries = listOf(SavedAccount(origin, email, cookies)))
    }

    internal fun removeLegacyAccounts() {
        if (prefs.contains(KEY_INSTANCE_URL) || prefs.contains(KEY_EMAIL) || prefs.contains(KEY_COOKIES)) {
            prefs.edit().remove(KEY_INSTANCE_URL).remove(KEY_EMAIL).remove(KEY_COOKIES).commit()
        }
    }

    var themeMode: String
        get() = prefs.getString(KEY_THEME, ThemeMode.System.name).orEmpty()
        set(value) = prefs.edit().putString(KEY_THEME, value).apply()

    fun themePrefs(): ThemePrefs = ThemePrefs(ThemeMode.parse(themeMode))

    fun saveTheme(prefs: ThemePrefs) {
        themeMode = prefs.mode.name
    }

    companion object {
        private const val KEY_INSTANCE_URL = "instance_url"
        private const val KEY_EMAIL = "email"
        private const val KEY_COOKIES = "cookies"
        private const val KEY_THEME = "theme_mode"

        val json: Json = Json {
            ignoreUnknownKeys = true
            explicitNulls = false
            isLenient = true
        }
    }
}
