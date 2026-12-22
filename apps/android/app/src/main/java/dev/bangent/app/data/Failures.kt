package dev.bangent.app.data

/** A failure with enough structure for the UI to say something actionable. */
sealed class AppFailure(message: String? = null, cause: Throwable? = null) : Exception(message, cause) {
    data object Unreachable : AppFailure()
    data class InvalidUrl(val problem: UrlProblem) : AppFailure()
    data class Http(val status: Int, val code: String, val serverMessage: String) : AppFailure(serverMessage)
    data class Network(val detail: String) : AppFailure(detail)
    data object Unauthorized : AppFailure()
    data object AccountStorage : AppFailure()
    data object LogoutUnconfirmed : AppFailure()
}

enum class UrlProblem { EMPTY, SCHEME, CREDENTIALS, PATH, QUERY, HOST }

enum class ThemeMode {
    System,
    Light,
    Dark;

    companion object {
        fun parse(value: String?): ThemeMode = entries.firstOrNull { it.name == value } ?: System
    }
}

data class ThemePrefs(val mode: ThemeMode = ThemeMode.System)
