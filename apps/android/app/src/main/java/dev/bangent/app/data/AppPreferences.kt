package dev.bangent.app.data

import android.content.Context
import android.content.ContextWrapper
import android.content.res.AssetManager
import android.content.res.Configuration
import android.content.res.Resources
import android.os.LocaleList
import kotlinx.serialization.json.Json
import java.util.Locale

/** User-selectable app language, defaulting to the device locale. */
enum class AppLanguage(val tag: String?) {
    System(null),
    English("en"),
    Chinese("zh-CN");

    fun toLocale(): Locale? = when (this) {
        System -> null
        English -> Locale.ENGLISH
        Chinese -> Locale.SIMPLIFIED_CHINESE
    }

    companion object {
        fun parse(value: String?): AppLanguage {
            val trimmed = value?.trim().orEmpty()
            if (trimmed.isEmpty()) return System
            entries.firstOrNull { it.name.equals(trimmed, ignoreCase = true) }?.let { return it }
            val normalized = trimmed.replace('_', '-').lowercase(Locale.ROOT)
            return when {
                normalized == "system" || normalized == "auto" -> System
                normalized == "en" || normalized.startsWith("en-") -> English
                normalized == "zh" || normalized.startsWith("zh-") -> Chinese
                else -> System
            }
        }
    }
}

/**
 * Wraps [base] so [resources] reflect the selected language while preserving the [ContextWrapper]
 * chain to the hosting Activity (needed for `startActivity` and `ActivityResultRegistryOwner`).
 */
internal class LocalizedContextWrapper(
    base: Context,
    private val localizedResources: Resources,
) : ContextWrapper(base) {
    override fun getResources(): Resources = localizedResources
    override fun getAssets(): AssetManager = localizedResources.assets
}

internal tailrec fun Context.unwrapLocalized(): Context = when (this) {
    is LocalizedContextWrapper -> baseContext.unwrapLocalized()
    else -> this
}

internal fun Configuration.primaryLocale(): Locale =
    if (locales.isEmpty) Locale.getDefault() else locales[0]

internal fun localizedConfiguration(base: Configuration, language: AppLanguage): Configuration {
    val locale = language.toLocale() ?: return base
    return Configuration(base).apply {
        setLocales(LocaleList(locale))
    }
}

internal fun Context.withAppLanguage(
    language: AppLanguage,
    baseConfig: Configuration = resources.configuration,
): Context {
    val unwrapped = unwrapLocalized()
    if (language == AppLanguage.System) return unwrapped
    val config = localizedConfiguration(baseConfig, language)
    val localizedRes = unwrapped.createConfigurationContext(config).resources
    return LocalizedContextWrapper(unwrapped, localizedRes)
}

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

    var appLanguageRaw: String
        get() = prefs.getString(KEY_LANGUAGE, AppLanguage.System.name).orEmpty()
        set(value) = prefs.edit().putString(KEY_LANGUAGE, value).apply()

    fun appLanguage(): AppLanguage = AppLanguage.parse(appLanguageRaw)

    fun saveLanguage(language: AppLanguage) {
        appLanguageRaw = language.name
    }

    companion object {
        private const val KEY_INSTANCE_URL = "instance_url"
        private const val KEY_EMAIL = "email"
        private const val KEY_COOKIES = "cookies"
        private const val KEY_THEME = "theme_mode"
        private const val KEY_LANGUAGE = "app_language"

        val json: Json = Json {
            ignoreUnknownKeys = true
            explicitNulls = false
            isLenient = true
        }
    }
}
