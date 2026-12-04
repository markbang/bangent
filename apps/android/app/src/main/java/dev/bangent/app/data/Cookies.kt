package dev.bangent.app.data

import kotlinx.serialization.Serializable
import okhttp3.Cookie
import okhttp3.CookieJar
import okhttp3.HttpUrl

@Serializable
internal class StoredCookie(
    val name: String,
    val value: String,
    val domain: String,
    val path: String,
    val hostOnly: Boolean,
    val secure: Boolean,
    val httpOnly: Boolean,
    val expiresAt: Long,
) {
    fun toCookie(): Cookie = Cookie.Builder()
        .name(name)
        .value(value)
        .apply {
            if (hostOnly) hostOnlyDomain(domain) else domain(domain)
            path(path)
            expiresAt(expiresAt)
            if (secure) secure()
            if (httpOnly) httpOnly()
        }
        .build()
}

@Serializable
internal data class CookieState(val cookies: List<StoredCookie> = emptyList())

internal class AccountCookieJar(private val origin: HttpUrl, initial: List<StoredCookie> = emptyList()) : CookieJar {
    private val cookies = mutableMapOf<String, Cookie>()

    init {
        saveFromResponse(origin, initial.mapNotNull { runCatching { it.toCookie() }.getOrNull() })
    }

    @Synchronized
    override fun saveFromResponse(url: HttpUrl, cookies: List<Cookie>) {
        if (!isOrigin(url)) return
        for (cookie in cookies) {
            if (cookie.name !in authCookies || cookie.domain != origin.host || cookie.path != "/") continue
            if (cookie.expiresAt <= System.currentTimeMillis()) this.cookies.remove(cookie.name)
            else this.cookies[cookie.name] = cookie
        }
    }

    // Honor the exact configured origin, including explicit LAN HTTP, even though Bangent always sets Secure.
    @Synchronized
    override fun loadForRequest(url: HttpUrl): List<Cookie> = if (isOrigin(url)) {
        cookies.values.filter { it.expiresAt > System.currentTimeMillis() }
    } else emptyList()

    fun csrf(): String? = loadForRequest(origin).firstOrNull { it.name == ApiClient.CSRF_COOKIE }?.value

    fun snapshot(): List<StoredCookie> = loadForRequest(origin).map {
        StoredCookie(it.name, it.value, it.domain, it.path, it.hostOnly, it.secure, it.httpOnly, it.expiresAt)
    }

    @Synchronized
    fun clear() = cookies.clear()

    private fun isOrigin(url: HttpUrl) = url.scheme == origin.scheme && url.host == origin.host && url.port == origin.port

    private companion object {
        val authCookies = setOf("bangent_session", ApiClient.CSRF_COOKIE)
    }
}
