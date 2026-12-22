package dev.bangent.app.data

import kotlinx.serialization.json.JsonObject
import okhttp3.Cookie
import okhttp3.HttpUrl
import okhttp3.Interceptor
import okhttp3.Response
import java.net.ProtocolException
import java.util.concurrent.atomic.AtomicReference

internal class LoginRejected(val failure: AppFailure = AppFailure.Unauthorized) : ProtocolException()

/** One handshake, then one immutable login. Never let OkHttp merge a late Set-Cookie into another request. */
internal class LoginBinding(
    private val origin: HttpUrl,
    initial: List<StoredCookie>,
    private val requiresGeneration: () -> Boolean,
    private val rememberStrict: () -> Unit,
    private val expired: () -> Unit,
) {
    private enum class Phase { Verifying, Active, SigningOut, Closed }
    private class Exchange(var dispatched: Boolean = false)

    private val phase = AtomicReference(Phase.Verifying)
    private val cookies = AccountCookieJar(origin, initial)
    private var generation: String? = null
    private var owner: String? = null

    val active get() = phase.get() == Phase.Active
    val issuedGeneration get() = generation != null
    val hasSession get() = pair().size == 2

    private fun pair() = cookies.loadForRequest(origin).filter { it.value.isNotEmpty() }

    fun bind(email: String): List<StoredCookie> {
        val snapshot = cookies.snapshot()
        if (snapshot.size != 2 || (!issuedGeneration && requiresGeneration())) throw AppFailure.Unauthorized
        owner = email
        check(phase.compareAndSet(Phase.Verifying, Phase.Active))
        return snapshot
    }

    fun retire(signOut: Boolean = false) {
        phase.compareAndSet(Phase.Active, if (signOut) Phase.SigningOut else Phase.Closed)
    }

    // Check at dispatch, not when a coroutine creates or enqueues a request.
    fun dispatch(chain: Interceptor.Chain): Response {
        val request = chain.request()
        if (originOf(request.url) != originOf(origin)) throw LoginRejected()
        // OkHttp can replace a stale pooled socket for reads, but only the caller may retry a write.
        val writing = request.method != "GET"
        if (writing) {
            val exchange = request.tag(Exchange::class.java) ?: throw LoginRejected()
            if (exchange.dispatched) throw ProtocolException("Unexpected HTTP follow-up.")
            exchange.dispatched = true
        }
        val path = request.url.encodedPath
        when (path) {
            HEALTH, STATE, LOGIN, SETUP -> {
                if (phase.get() != Phase.Verifying) throw LoginRejected()
                return chain.proceed(request)
            }
            LOGOUT -> if (!phase.compareAndSet(Phase.SigningOut, Phase.Closed)) throw LoginRejected()
            ME -> if (!active && phase.get() != Phase.Verifying) throw LoginRejected()
            else -> if (!active) throw LoginRejected()
        }
        val pair = pair()
        if (pair.size != 2 || (path != ME && !issuedGeneration && requiresGeneration())) reject()
        val authenticated = request.newBuilder()
            .header("Cookie", pair.joinToString("; ") { "${it.name}=${it.value}" })
        if (writing || path == ME) authenticated.header("x-csrf-token", pair.single { it.name == ApiClient.CSRF_COOKIE }.value)
        if (writing) generation?.let { authenticated.header(GENERATION, it) }
        return chain.proceed(authenticated.build())
    }

    // Inspect after transparent decompression, before cancellation, decoding, SSE or retry handlers can swallow the signal.
    fun inspect(chain: Interceptor.Chain): Response {
        val request = chain.request()
        if (phase.get() == Phase.Closed || (phase.get() == Phase.SigningOut && request.url.encodedPath != LOGOUT)) {
            throw LoginRejected()
        }
        val response = chain.proceed(request.newBuilder().tag(Exchange::class.java, Exchange()).build())
        try {
            val path = response.request.url.encodedPath
            val issuing = path == LOGIN || path == SETUP
            if (response.code == 409 && ("1" in response.headers.values(CONFLICT) || response.errorCode() == "login-changed")) {
                reject(strict = true)
            }
            if (path == HEALTH || path == STATE || path == LOGOUT) return response
            if (phase.get() == Phase.Closed || phase.get() == Phase.SigningOut) throw LoginRejected()
            val denied = active && response.code == 403 && (path == ME || response.errorCode() in setOf("csrf", "cross-origin"))
            if (!issuing && (response.code == 401 || denied)) reject()
            if (response.isSuccessful && (issuing || path == ME)) {
                val values = response.headers.values(GENERATION)
                if (values.isNotEmpty()) {
                    val value = values.singleOrNull()?.takeIf { FORMAT.matches(it) } ?: reject(strict = true)
                    if ((active || issuedGeneration) && value != generation) reject(strict = true)
                    rememberStrict()
                    if (!active) generation = value
                } else if (issuedGeneration || ((issuing || active) && requiresGeneration())) reject()
                // An unbound restore may verify again. bind() still requires a generation for a known strict site.
                if (active && response.userEmail() != owner) reject()
            }
            val received = Cookie.parseAll(origin, response.headers).filter { it.name == "bangent_session" || it.name == ApiClient.CSRF_COOKIE }
            if (issuing && response.isSuccessful) {
                if (received.size != 2) reject()
                cookies.saveFromResponse(origin, received)
                if (!hasSession) reject()
            } else if (received.any { cookie -> cookie !in pair() }) reject()
            return response
        } catch (failure: Exception) {
            response.close()
            throw failure
        }
    }

    private fun Response.errorCode(): String? = runCatching {
        val body = AppPreferences.json.parseToJsonElement(peekBody(8192).string()) as JsonObject
        (body["error"] as? JsonObject)?.string("code")
    }.getOrNull()

    private fun Response.userEmail() = runCatching {
        AppPreferences.json.decodeFromString<UserEnvelope>(peekBody(8192).string()).user.email
    }.getOrNull()

    private fun reject(strict: Boolean = false): Nothing {
        val notify = phase.getAndSet(Phase.Closed) == Phase.Active
        try {
            if (strict) rememberStrict()
        } finally {
            if (notify) expired()
        }
        throw LoginRejected()
    }

    private companion object {
        const val HEALTH = "/api/health"
        const val STATE = "/api/auth/state"
        const val LOGIN = "/api/auth/login"
        const val SETUP = "/api/auth/setup"
        const val ME = "/api/auth/me"
        const val LOGOUT = "/api/auth/logout"
        const val GENERATION = "x-bangent-login-generation"
        const val CONFLICT = "x-bangent-login-conflict"
        val FORMAT = Regex("[A-Za-z0-9_-]{22,86}")
    }
}
