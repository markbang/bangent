package dev.bangent.app.ui

import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource
import dev.bangent.app.R
import dev.bangent.app.data.AppFailure
import dev.bangent.app.data.UrlProblem

@Composable
fun failureText(failure: AppFailure?): String? {
    if (failure == null) return null
    return when (failure) {
        AppFailure.Unreachable -> stringResource(R.string.error_unreachable)
        is AppFailure.InvalidUrl -> when (failure.problem) {
            UrlProblem.EMPTY, UrlProblem.HOST, UrlProblem.SCHEME, UrlProblem.PATH, UrlProblem.QUERY, UrlProblem.CREDENTIALS ->
                stringResource(R.string.error_invalid_url)
        }

        AppFailure.Unauthorized -> stringResource(R.string.login_verification_failed)
        AppFailure.AccountStorage -> stringResource(R.string.error_account_storage)
        AppFailure.LogoutUnconfirmed -> stringResource(R.string.logout_unconfirmed)
        is AppFailure.Network -> stringResource(R.string.error_network, failure.detail)
        is AppFailure.Http -> when (failure.code) {
            "invalid-credentials" -> stringResource(R.string.error_invalid_credentials)
            "rate-limited" -> stringResource(R.string.error_rate_limited)
            "setup-complete" -> stringResource(R.string.error_setup_complete)
            "invalid-setup" -> failure.serverMessage ?: stringResource(R.string.error_invalid_setup)
            "csrf" -> stringResource(R.string.error_csrf)
            "unauthorized" -> stringResource(R.string.session_expired)
            "not-found" -> stringResource(R.string.error_not_found)
            else -> failure.serverMessage ?: stringResource(R.string.error_http, failure.status)
        }
    }
}
