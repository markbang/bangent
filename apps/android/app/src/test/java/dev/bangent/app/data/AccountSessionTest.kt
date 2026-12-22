package dev.bangent.app.data

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import okhttp3.ConnectionSpec
import okhttp3.Cookie
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

class AccountSessionTest {
    private val email = "owner@example.test"
    private val sessions = ConcurrentHashMap<Int, String>()
    private val store = MemoryStore()
    private val http = OkHttpClient.Builder().connectionSpecs(listOf(ConnectionSpec.CLEARTEXT)).build()
    private val firstServer = server()
    private val secondServer = server()
    private val first = originOf(firstServer.url("/"))
    private val second = originOf(secondServer.url("/"))

    @After
    fun close() {
        http.dispatcher.cancelAll()
        firstServer.close()
        secondServer.close()
        http.dispatcher.executorService.shutdown()
        http.dispatcher.executorService.awaitTermination(5, TimeUnit.SECONDS)
        http.connectionPool.evictAll()
    }

    @Test
    fun `restart restores the last account and switching does not sign either out`() = runBlocking {
        val controller = controller(this)
        controller.signIn(first)
        controller.addAccount()
        controller.signIn(second)
        val restored = controller(this)
        assertEquals(second, restored.await<AuthState.SignedIn>().baseUrl)
        assertEquals(listOf(first, second), restored.accounts.value.map { it.origin })
        restored.select(first)
        assertEquals(first, restored.await<AuthState.SignedIn>().baseUrl)
        assertEquals(listOf(first, second), restored.accounts.value.map { it.origin })
        assertEquals(first, controller(this).await<AuthState.SignedIn>().baseUrl)
    }

    @Test
    fun `an unreachable account is kept and another account can still open`() = runBlocking {
        val controller = controller(this)
        controller.signIn(first)
        controller.addAccount()
        controller.signIn(second)
        secondServer.close()
        val restored = controller(this)
        assertEquals(AppFailure.Unreachable, restored.await<AuthState.Accounts>().error)
        assertEquals(listOf(first, second), restored.accounts.value.map { it.origin })
        restored.select(first)
        assertEquals(first, restored.await<AuthState.SignedIn>().baseUrl)
    }

    @Test
    fun `expired account asks for sign-in and signing out only removes the selected account`() = runBlocking {
        val controller = controller(this)
        controller.signIn(first)
        controller.addAccount()
        controller.signIn(second)
        sessions.remove(firstServer.port)
        controller.select(first)
        val expired = controller.await<AuthState.Credentials>()
        assertEquals(email, expired.email)
        assertEquals(AppFailure.Unauthorized, expired.error)
        controller.submit(email, "password")
        controller.signOut(controller.await<AuthState.SignedIn>().api)
        controller.await<AuthState.Accounts>()
        assertEquals(listOf(second), controller.accounts.value.map { it.origin })
        controller.select(second)
        assertEquals(second, controller.await<AuthState.SignedIn>().baseUrl)
    }

    @Test
    fun `a retired connection cannot dispatch or interrupt the current account`() = runBlocking {
        val controller = controller(this)
        val old = controller.signIn(first)
        controller.addAccount()
        controller.signIn(second)
        sessions.remove(firstServer.port)
        val count = firstServer.requestCount
        assertEquals(AppFailure.Unauthorized, runCatching { old.api.me() }.exceptionOrNull())
        assertEquals(count, firstServer.requestCount)
        yield()
        assertEquals(second, (controller.auth.value as AuthState.SignedIn).baseUrl)
    }

    @Test
    fun `leaving an account can cancel its idle event stream`() = runBlocking {
        val signedIn = controller(this).signIn(first)
        val firstEvent = CompletableDeferred<String>()
        val stream = launch { signedIn.api.sessionListEvents().collect { firstEvent.complete(it.data) } }
        try {
            assertEquals("{}", withTimeout(5_000) { firstEvent.await() })
        } finally {
            withTimeout(5_000) { stream.cancelAndJoin() }
        }
    }

    @Test
    fun `session and CSRF cookies are scoped by scheme host and port`() {
        val origin = first.toHttpUrl()
        val session = checkNotNull(Cookie.parse(origin, "bangent_session=test; Path=/; Secure; HttpOnly"))
        val csrf = checkNotNull(Cookie.parse(origin, "bangent_csrf=csrf; Path=/; Secure"))
        val jar = AccountCookieJar(origin)
        jar.saveFromResponse(origin, listOf(session, csrf))
        assertEquals("test", jar.loadForRequest(origin.resolve("api/auth/me")!!).first { it.name == session.name }.value)
        listOf(second.toHttpUrl(), origin.newBuilder().host("other.test").build(), origin.newBuilder().scheme("https").build()).forEach {
            assertTrue(jar.loadForRequest(it).isEmpty())
        }
        val fresh = AccountCookieJar(origin, jar.snapshot())
        assertEquals("csrf", fresh.csrf())
        fresh.clear()
        assertNull(fresh.csrf())
        assertEquals("csrf", jar.csrf())
    }

    private fun server(): MockWebServer = MockWebServer().apply {
        dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val response = MockResponse.Builder()
                val user = """{"user":{"email":"$email"}}"""
                val authorized = sessions[port]?.let { token ->
                    request.headers["Cookie"]?.split("; ")?.contains("bangent_session=$token")
                } == true
                return when (request.url.encodedPath) {
                    "/api/health" -> response.body("""{"ok":true}""")
                    "/api/auth/state" -> response.body("""{"setupRequired":false}""")
                    "/api/auth/login" -> {
                        val token = "session-$port"
                        sessions[port] = token
                        response.addHeader("Set-Cookie", "bangent_session=$token; Path=/; Secure; HttpOnly; Max-Age=3600")
                            .addHeader("Set-Cookie", "bangent_csrf=csrf-$port; Path=/; Secure; Max-Age=3600")
                            .body(user)
                    }
                    "/api/auth/me" -> if (authorized) response.body(user) else response.code(401).body("""{"error":"unauthorized"}""")
                    "/api/sessions" -> response.addHeader("Content-Type", "text/event-stream")
                        .body("data: {}\n\n" + " ".repeat(10))
                        .throttleBody(10, 8, TimeUnit.SECONDS)
                    "/api/auth/logout" -> {
                        if (authorized && request.headers["x-csrf-token"] == "csrf-$port") sessions.remove(port)
                        response.code(204)
                    }
                    else -> response.code(404)
                }.build()
            }
        }
        start()
    }

    private fun controller(scope: CoroutineScope) = AccountSession(store, scope, http)

    private suspend fun AccountSession.signIn(origin: String): AuthState.SignedIn {
        await<AuthState.Server>()
        connect(origin)
        await<AuthState.Credentials>()
        submit(email, "password")
        return await<AuthState.SignedIn>()
    }

    private suspend inline fun <reified T : AuthState> AccountSession.await(): T = withTimeout(30_000) {
        auth.first { it is T } as T
    }

    private class MemoryStore : AccountStore {
        @Volatile private var value = "{}"
        override fun load(): SavedAccounts = AppPreferences.json.decodeFromString(value)
        override fun save(accounts: SavedAccounts) { value = AppPreferences.json.encodeToString(accounts) }
    }
}
