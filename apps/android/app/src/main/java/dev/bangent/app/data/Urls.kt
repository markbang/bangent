package dev.bangent.app.data

import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/** The origin of a self-hosted server: http(s), no path, no credentials, no query. */
fun normalizeInstanceUrl(raw: String): HttpUrl {
    val trimmed = raw.trim()
    if (trimmed.isEmpty()) throw AppFailure.InvalidUrl(UrlProblem.EMPTY)
    val withScheme = if (trimmed.contains("://")) trimmed else "http://$trimmed"
    val url = withScheme.toHttpUrlOrNull() ?: throw AppFailure.InvalidUrl(UrlProblem.SCHEME)
    if (url.scheme != "http" && url.scheme != "https") throw AppFailure.InvalidUrl(UrlProblem.SCHEME)
    if (url.username.isNotEmpty() || url.password.isNotEmpty()) throw AppFailure.InvalidUrl(UrlProblem.CREDENTIALS)
    if (url.host.isEmpty()) throw AppFailure.InvalidUrl(UrlProblem.HOST)
    if (url.query != null) throw AppFailure.InvalidUrl(UrlProblem.QUERY)
    if (url.encodedPath != "/") throw AppFailure.InvalidUrl(UrlProblem.PATH)
    return url.newBuilder().encodedPath("/").build()
}

fun originOf(url: HttpUrl): String = url.newBuilder()
    .encodedPath("/")
    .query(null)
    .fragment(null)
    .build()
    .toString()
    .trimEnd('/')
