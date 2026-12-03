package dev.bangent.app.data

import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import okhttp3.Cookie
import okhttp3.CookieJar
import okhttp3.HttpUrl

@Serializable
private data class StoredCookie(
    val name: String,
    val value: String,
    val domain: String,
    val path: String,
    val hostOnly: Boolean,
    val secure: Boolean,
    val httpOnly: Boolean,
    val expiresAt: Long,
)

@Serializable
private data class CookieState(val cookies: List<StoredCookie> = emptyList())

/**
 * OkHttp's cookie jar, persisted as JSON. It deliberately ignores the `Secure` attribute: a self-hosted instance on a LAN
 * is usually plain http, and the server sets its cookies `Secure` for the public https deployment. Like a browser that was
 * told to trust this origin, the app only ever sends a cookie back to that same host.
 */
class PersistentCookieJar(private val prefs: AppPreferences) : CookieJar {
    private val json = AppPreferences.json
    private val lock = Any()

    override fun saveFromResponse(url: HttpUrl, cookies: List<Cookie>) {
        if (cookies.isEmpty()) return
        synchronized(lock) {
            val now = System.currentTimeMillis()
            val merged = load().associateBy { it.identity() }.toMutableMap()
            for (cookie in cookies) {
                val stored = cookie.toStored()
                if (stored.expiresAt <= now) merged.remove(stored.identity()) else merged[stored.identity()] = stored
            }
            save(merged.values.filter { it.expiresAt > now })
        }
    }

    override fun loadForRequest(url: HttpUrl): List<Cookie> {
        val now = System.currentTimeMillis()
        return synchronized(lock) {
            load().filter { it.expiresAt > now && it.matches(url) }.map { it.toCookie() }
        }
    }

    fun value(name: String): String? = synchronized(lock) {
        load().firstOrNull { it.name == name && it.expiresAt > System.currentTimeMillis() }?.value
    }

    fun clear() = synchronized(lock) {
        prefs.cookieState = ""
    }

    private fun load(): List<StoredCookie> {
        val raw = prefs.cookieState
        if (raw.isEmpty()) return emptyList()
        return runCatching { json.decodeFromString(CookieState.serializer(), raw).cookies }.getOrDefault(emptyList())
    }

    private fun save(cookies: Collection<StoredCookie>) {
        prefs.cookieState = json.encodeToString(CookieState.serializer(), CookieState(cookies.toList()))
    }

    private fun List<StoredCookie>.associateByIdentity(): Map<String, StoredCookie> = associateBy { it.identity() }
}

private fun StoredCookie.identity(): String = "$name\u0000$domain\u0000$path"

private fun StoredCookie.matches(url: HttpUrl): Boolean {
    val hostMatches = if (hostOnly) url.host == domain else url.host == domain || url.host.endsWith(".$domain")
    if (!hostMatches) return false
    val requestPath = url.encodedPath
    val pathMatches = path == "/" || requestPath == path || requestPath.startsWith(path.trimEnd('/') + "/")
    return pathMatches
}

private fun StoredCookie.toCookie(): Cookie = Cookie.Builder()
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

private fun Cookie.toStored(): StoredCookie = StoredCookie(
    name = name,
    value = value,
    domain = domain,
    path = path,
    hostOnly = hostOnly,
    secure = secure,
    httpOnly = httpOnly,
    expiresAt = expiresAt,
)

@Suppress("unused")
private val unusedListSerializer = ListSerializer(StoredCookie.serializer())
