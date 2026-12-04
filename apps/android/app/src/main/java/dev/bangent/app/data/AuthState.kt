package dev.bangent.app.data

sealed interface AuthState {
    data object Loading : AuthState

    data class Accounts(val error: AppFailure? = null, val storageAvailable: Boolean = true) : AuthState

    data class Server(
        val baseUrl: String = "",
        val busy: Boolean = false,
        val error: AppFailure? = null,
    ) : AuthState

    data class Credentials(
        val baseUrl: String,
        val setupRequired: Boolean,
        val email: String = "",
        val busy: Boolean = false,
        val error: AppFailure? = null,
    ) : AuthState

    data class SignedIn(val baseUrl: String, val email: String, val api: ApiClient) : AuthState
}

data class AccountSummary(val origin: String, val email: String)
