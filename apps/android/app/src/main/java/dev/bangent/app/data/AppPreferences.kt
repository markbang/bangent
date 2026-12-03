package dev.bangent.app.data

import android.content.Context
import kotlinx.serialization.json.Json

class AppPreferences(context: Context) {
    private val prefs = context.getSharedPreferences("bangent", Context.MODE_PRIVATE)

    var instanceUrl: String
        get() = prefs.getString(KEY_INSTANCE_URL, "").orEmpty()
        set(value) = prefs.edit().putString(KEY_INSTANCE_URL, value).apply()

    var email: String
        get() = prefs.getString(KEY_EMAIL, "").orEmpty()
        set(value) = prefs.edit().putString(KEY_EMAIL, value).apply()

    var cookieState: String
        get() = prefs.getString(KEY_COOKIES, "").orEmpty()
        set(value) = prefs.edit().putString(KEY_COOKIES, value).apply()

    var themeMode: String
        get() = prefs.getString(KEY_THEME, ThemeMode.System.name).orEmpty()
        set(value) = prefs.edit().putString(KEY_THEME, value).apply()

    var dynamicColor: Boolean
        get() = prefs.getBoolean(KEY_DYNAMIC_COLOR, true)
        set(value) = prefs.edit().putBoolean(KEY_DYNAMIC_COLOR, value).apply()

    var draftPrefix: String
        get() = prefs.getString(KEY_DRAFT_PREFIX, "").orEmpty()
        set(value) = prefs.edit().putString(KEY_DRAFT_PREFIX, value).apply()

    fun clearCookies() {
        cookieState = ""
    }

    fun themePrefs(): ThemePrefs = ThemePrefs(ThemeMode.parse(themeMode), dynamicColor)

    fun saveTheme(prefs: ThemePrefs) {
        themeMode = prefs.mode.name
        dynamicColor = prefs.dynamicColor
    }

    companion object {
        private const val KEY_INSTANCE_URL = "instance_url"
        private const val KEY_EMAIL = "email"
        private const val KEY_COOKIES = "cookies"
        private const val KEY_THEME = "theme_mode"
        private const val KEY_DYNAMIC_COLOR = "dynamic_color"
        private const val KEY_DRAFT_PREFIX = "draft_"

        val json: Json = Json {
            ignoreUnknownKeys = true
            explicitNulls = false
            isLenient = true
        }
    }
}
