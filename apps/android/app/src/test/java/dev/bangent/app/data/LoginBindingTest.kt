package dev.bangent.app.data

import dev.bangent.app.ui.chat.DraftSaver
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonObject
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import okhttp3.ConnectionSpec
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.UnknownHostException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

class LoginBindingTest {
    private val store = object : AccountStore {
        @Volatile var encoded = "{}"
        override fun load() = AppPreferences.json.decodeFromString<SavedAccounts>(encoded)
        override fun save(accounts: SavedAccounts) { encoded = AppPreferences.json.encodeToString(accounts) }
    }
    private val http = OkHttpClient.Builder().connectionSpecs(listOf(ConnectionSpec.CLEARTEXT)).build()
    private val email = "owner@example.test"
    private val user = """{"user":{"email":"$email"}}"""
    private val header = "x-bangent-login-generation"
    private val serial = AtomicInteger()
    private val live = ConcurrentHashMap.newKeySet<Int>()
    private val received = CopyOnWriteArrayList<String>()
    private val committed = CopyOnWriteArrayList<String>()
    private val revoked = CompletableDeferred<Int>()
    private val session = "/api/sessions/s"
    private val uploads = "$session/attachments/uploads"
    @Volatile private var strict = true
    @Volatile private var setup = false
    @Volatile private var draft = ""
    @Volatile private var invalidHeaders = false
    @Volatile private var intercept: (RecordedRequest, Int) -> MockResponse? = { _, _ -> null }
    @Volatile private var identity: (String, Int) -> List<String> = { _, id -> if (strict) listOf(generation(id)) else emptyList() }
    private val server = MockWebServer().apply {
        dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest) = respond(request)
        }
        start()
    }
    private val origin = originOf(server.url("/"))

    private fun generation(id: Int) = "generation_${id.toString().padStart(16, '0')}"
    private fun json(body: String = "{}", status: Int = 200) = MockResponse.Builder().code(status).body(body).build()
    private fun conflict() = MockResponse.Builder().code(409).addHeader("x-bangent-login-conflict", "1").body("!").build()

    private fun respond(request: RecordedRequest): MockResponse {
        val path = request.url.encodedPath
        val operation = "${request.method} $path"
        received += operation
        val cookies = request.headers["Cookie"]?.split("; ").orEmpty()
        val csrf = request.headers["x-csrf-token"]
        val generations = request.headers.values(header)
        val issuing = path == "/api/auth/login" || path == "/api/auth/setup"
        if (issuing || path == "/api/health" || path == "/api/auth/state") {
            if (cookies.isNotEmpty() || csrf != null || generations.isNotEmpty()) invalidHeaders = true
            if (!issuing) return json("""{"ok":true,"setupRequired":$setup}""")
            setup = false
            val id = serial.incrementAndGet()
            live.add(id)
            return MockResponse.Builder()
                .addHeader("Set-Cookie", "bangent_session=s$id; Path=/; Secure; HttpOnly")
                .addHeader("Set-Cookie", "bangent_csrf=c$id; Path=/; Secure")
                .apply { identity(path, id).forEach { addHeader(header, it) } }.body(user).build()
        }
        val id = live.firstOrNull { cookies.toSet() == setOf("bangent_session=s$it", "bangent_csrf=c$it") }
            ?: return json(status = 401)
        if (request.method == "GET") {
            if (generations.isNotEmpty() || (path == "/api/auth/me" && csrf != "c$id")) invalidHeaders = true
            intercept(request, id)?.let { return it }
            if (path == "/api/auth/me") return MockResponse.Builder()
                .apply { identity(path, id).forEach { addHeader(header, it) } }.body(user).build()
            if (path == session) return json(AppPreferences.json.encodeToString(SnapshotDto(draft = draft)))
            return json()
        }
        if (csrf != "c$id" || request.headers["origin"] != origin) {
            invalidHeaders = true
            return json(status = 403)
        }
        if (strict && generations != listOf(generation(id))) return conflict()
        if (!strict && generations.isNotEmpty()) invalidHeaders = true
        intercept(request, id)?.let { return it }
        committed += operation
        if (path == "/api/auth/logout") {
            live.remove(id)
            revoked.complete(id)
        }
        if (path == "$session/draft") draft = AppPreferences.json.decodeFromString<DraftBody>(request.body!!.utf8()).draft
        if (path == "$session/search") return json("""{"hits":[],"next":null,"traceEpoch":"e"}""")
        return json()
    }

    @After
    fun close() {
        http.dispatcher.cancelAll()
        server.close()
        http.dispatcher.executorService.shutdown()
        http.dispatcher.executorService.awaitTermination(5, TimeUnit.SECONDS)
        http.connectionPool.evictAll()
        assertFalse(invalidHeaders)
    }

    private suspend inline fun <reified T : AuthState> AccountSession.await(): T = withTimeout(5_000) {
        auth.first { it is T && (it !is AuthState.Credentials || !it.busy) } as T
    }

    private suspend fun AccountSession.enter() {
        await<AuthState.Server>()
        connect(origin)
        await<AuthState.Credentials>()
        submit(email, "example-password")
    }

    private suspend fun AccountSession.signIn(): ApiClient {
        enter()
        return await<AuthState.SignedIn>().api
    }

    @Test
    fun `setup binds all protected methods including bounded reads slow calls binary chunks and one logout`() = runBlocking {
        setup = true
        val accounts = AccountSession(store, this, http)
        val api = accounts.signIn()
        assertEquals(listOf("GET /api/health", "GET /api/auth/state", "POST /api/auth/setup", "GET /api/auth/me"), received)
        with(api) {
            createProject("test")
            deleteProject("p")
            createSession(null)
            renameSession("s", "test")
            deleteSession("s")
            restoreSession("s")
            searchHistory("s", "query", null)
            checkFiles("s", listOf("test"))
            prompt("s", "text", "r")
            bash("s", "echo", false, "r2")
            ackResult("s", "result")
            abort("s")
            compact("s", null)
            fork("s", "entry")
            clone("s")
            trust("s", "once")
            answerUi("s", "request", JsonObject(emptyMap()))
            saveDraft("s", "first")
            setModel("s", "provider", "model", null)
            setThinking("s", "low")
            beginUpload("s", BeginUploadBody("file", "text/plain", 1))
            appendUpload("s", "u", byteArrayOf(1), 0)
            saveDefaultModel("provider", "model")
            addExtension("pkg")
            removeExtension("pkg")
            assertEquals("first", snapshot("s").draft)
        }
        accounts.signOut(api)
        accounts.signOut(api)
        assertEquals(1, withTimeout(5_000) { revoked.await() })
        assertEquals(26, committed.distinct().size)
        assertEquals(26, committed.size)
        assertEquals(31, received.size)
        assertTrue(live.isEmpty())
        assertTrue(store.load().entries.isEmpty())
        assertFalse(store.encoded.contains(generation(1)))
        strict = false
        val restart = AccountSession(store, this, http)
        restart.enter()
        assertEquals(AppFailure.Unauthorized, restart.await<AuthState.Credentials>().error)
    }

    @Test
    fun `old login and saved account work while cold upgrade binds before any edit and pins across restart`() = runBlocking {
        strict = false
        val old = AccountSession(store, this, http).signIn()
        old.saveDraft("s", "legacy")
        assertFalse(store.encoded.contains("strictOrigins"))
        val upgraded = AccountSession(store, this, http).await<AuthState.SignedIn>().api
        assertEquals("legacy", upgraded.snapshot("s").draft)
        strict = true
        val cold = AccountSession(store, this, http).await<AuthState.SignedIn>().api
        cold.saveDraft("s", "cold")
        assertEquals("cold", cold.snapshot("s").draft)
        assertEquals(4, received.count { it == "GET /api/auth/me" })
        assertEquals(1, serial.get())
        strict = false
        assertEquals(AppFailure.Unauthorized, AccountSession(store, this, http).await<AuthState.Credentials>().error)
        assertEquals(2, committed.size)
        assertTrue(store.load().entries.single().cookies.isEmpty())
    }

    @Test
    fun `a pre-update account file survives an outage a switch and strict recovery without new credentials`() = runBlocking {
        val other = MockWebServer()
        other.start()
        try {
            val second = originOf(other.url("/"))
            fun legacyEntry(site: String, host: String, id: Int) = """{
                "origin":"$site","email":"$email","cookies":[
                {"name":"bangent_session","value":"s$id","domain":"$host","path":"/","hostOnly":true,"secure":true,"httpOnly":true,"expiresAt":253402300799999},
                {"name":"bangent_csrf","value":"c$id","domain":"$host","path":"/","hostOnly":true,"secure":true,"httpOnly":false,"expiresAt":253402300799999}]
            }"""
            store.encoded = """{"activeOrigin":"$origin","entries":[
                ${legacyEntry(origin, server.url("/").host, 7)},${legacyEntry(second, other.url("/").host, 8)}]}"""
            val original = store.encoded
            live.add(7)
            repeat(2) { other.enqueue(json(user)) }
            val offline = AtomicBoolean(true)
            val network = http.newBuilder().addInterceptor { chain ->
                if (offline.get() && chain.request().url.port == server.port) throw UnknownHostException()
                chain.proceed(chain.request())
            }.build()
            val accounts = AccountSession(store, this, network)
            assertEquals(AppFailure.Unreachable, accounts.await<AuthState.Accounts>().error)
            assertTrue(store.encoded == original)
            assertEquals(listOf(origin, second), accounts.accounts.value.map { it.origin })
            accounts.select(second)
            val previous = accounts.await<AuthState.SignedIn>()
            assertEquals(second, previous.baseUrl)
            assertEquals(2, other.requestCount)
            repeat(2) {
                val request = other.takeRequest()
                assertEquals("/api/auth/me", request.url.encodedPath)
                assertTrue(request.headers["x-csrf-token"] == "c8")
                assertTrue(request.headers["Cookie"]?.split("; ")?.toSet() == setOf("bangent_session=s8", "bangent_csrf=c8"))
            }
            offline.set(false)
            accounts.select(origin)
            val current = accounts.await<AuthState.SignedIn>()
            assertEquals(origin, current.baseUrl)
            assertEquals(AppFailure.Unauthorized, runCatching { previous.api.saveDraft("s", "stale") }.exceptionOrNull())
            assertEquals(2, other.requestCount)
            current.api.saveDraft("s", "recovered")
            assertEquals("recovered", current.api.snapshot("s").draft)
            assertEquals(listOf("GET /api/auth/me", "PUT $session/draft", "GET $session"), received)
            assertEquals(setOf(origin), store.load().strictOrigins)
            assertEquals(listOf(2, 2), store.load().entries.map { it.cookies.size })
        } finally {
            other.close()
        }
    }

    @Test
    fun `a forbidden restore retains the login and one missing header still requires strict verification`() = runBlocking {
        AccountSession(store, this, http).signIn()
        val original = store.encoded
        intercept = { request, _ ->
            if (request.url.encodedPath == "/api/auth/me") json("""{"error":{"code":"cross-origin"}}""", 403) else null
        }
        val restored = AccountSession(store, this, http)
        assertEquals(403, (restored.await<AuthState.Accounts>().error as? AppFailure.Http)?.status)
        assertTrue(store.encoded == original)
        intercept = { _, _ -> null }
        val checks = AtomicInteger()
        identity = { _, id -> if (checks.incrementAndGet() == 1) emptyList() else listOf(generation(id)) }
        restored.select(origin)
        val current = restored.await<AuthState.SignedIn>().api
        assertEquals(2, checks.get())
        current.saveDraft("s", "verified")
        assertEquals("verified", draft)
        assertEquals(1, serial.get())
        assertEquals(1, committed.size)
    }

    @Test
    fun `a transport follow-up may recover a read but never dispatch the same project creation twice`() = runBlocking {
        val api = AccountSession(store, this, http).signIn()
        val firstRead = AtomicBoolean(true)
        intercept = { request, _ ->
            if (request.url.encodedPath == "/api/projects" ||
                (request.url.encodedPath == session && firstRead.getAndSet(false))) {
                MockResponse.Builder().code(503).addHeader("Retry-After", "0").body("{}").build()
            } else null
        }
        assertTrue(runCatching { api.createProject("once") }.isFailure)
        assertEquals(1, received.count { it == "POST /api/projects" })
        api.saveDraft("s", "still active")
        assertEquals("still active", api.snapshot("s").draft)
        assertEquals(2, received.count { it == "GET $session" })
    }

    @Test
    fun `one absent header cannot select legacy and a changed generation never rebinds`() = runBlocking {
        identity = { path, id -> if (path.endsWith("/me")) listOf(generation(id)) else emptyList() }
        val accounts = AccountSession(store, this, http)
        val api = accounts.signIn()
        api.ackResult("s", "a")
        identity = { _, id -> listOf(generation(id + 1)) }
        assertEquals(AppFailure.Unauthorized, runCatching { api.me() }.exceptionOrNull())
        accounts.await<AuthState.Credentials>()
        assertEquals(AppFailure.Unauthorized, runCatching { api.saveDraft("s", "old") }.exceptionOrNull())
        assertEquals(1, committed.size)
        assertEquals(0, received.count { it.endsWith("/draft") })
    }

    @Test
    fun `duplicate malformed and inconsistent identities never open private data or silently retry credentials`() = runBlocking {
        val accounts = AccountSession(store, this, http)
        identity = { _, id -> listOf(generation(id), generation(id)) }
        accounts.enter()
        assertEquals(AppFailure.Unauthorized, accounts.await<AuthState.Credentials>().error)
        identity = { _, _ -> listOf("short") }
        accounts.submit(email, "example-password")
        assertEquals(AppFailure.Unauthorized, accounts.await<AuthState.Credentials>().error)
        identity = { path, id -> listOf(generation(if (path.endsWith("/me")) id + 1 else id)) }
        accounts.submit(email, "example-password")
        assertEquals(AppFailure.Unauthorized, accounts.await<AuthState.Credentials>().error)
        assertEquals(3, serial.get())
        assertTrue(store.load().entries.isEmpty())
        assertTrue(committed.isEmpty())
    }

    @Test
    fun `offline draft recovers on same login but a hot upgrade freezes edits flush delivery and logout`() = runBlocking {
        strict = false
        val offline = AtomicBoolean(true)
        val attempts = AtomicInteger()
        val network = http.newBuilder().addInterceptor { chain ->
            if (chain.request().url.encodedPath.endsWith("/draft")) {
                attempts.incrementAndGet()
                if (offline.get()) throw UnknownHostException()
            }
            chain.proceed(chain.request())
        }.build()
        val accounts = AccountSession(store, this, network)
        val api = accounts.signIn()
        val saved = CompletableDeferred<Unit>()
        val saver = DraftSaver(this, debounceMs = 0, retryInitialMs = 1, save = {
            api.saveDraft("s", it)
            saved.complete(Unit)
        }, onFailureStateChanged = { if (it) offline.set(false) })
        saver.onChange("offline")
        assertFalse(saver.applyServerSnapshot(saver.snapshotToken(), "", "offline"))
        withTimeout(5_000) { saved.await() }
        assertEquals(3, attempts.get())
        assertEquals("offline", api.snapshot("s").draft)
        strict = true
        saver.onChange("unsynced")
        accounts.await<AuthState.Credentials>()
        coroutineScope { saver.flushOnClose(this, "unsynced") { accounts.isActive(api) } }
        val outcome = deliver(backoff = listOf(0, 0)) { api.prompt("s", "unsynced", "r") }
        assertTrue(outcome is Delivery.Refused)
        accounts.signOut(api)
        assertEquals(2, received.count { it.endsWith("/draft") })
        assertFalse(received.any { it.endsWith("/prompt") || it.endsWith("/logout") })
        assertEquals(1, received.count { it.endsWith("/me") })
        assertTrue(origin in store.load().strictOrigins)
        accounts.submit(email, "example-password")
        val fresh = accounts.await<AuthState.SignedIn>().api
        assertEquals("offline", fresh.snapshot("s").draft)
        fresh.saveDraft("s", "new")
        assertEquals("new", draft)
        assertEquals(2, committed.size)
    }

    @Test
    fun `business refusal preserves the login and delivery retries only on the original login`() = runBlocking {
        val accounts = AccountSession(store, this, http)
        val api = accounts.signIn()
        val attempts = AtomicInteger()
        intercept = { request, _ ->
            if (!request.url.encodedPath.endsWith("/prompt")) null else when (attempts.incrementAndGet()) {
                1 -> json("""{"error":{"code":"trust-required"}}""", 409)
                2 -> json(status = 503)
                3 -> null
                else -> conflict()
            }
        }
        suspend fun send(id: String) = deliver(backoff = listOf(0, 0)) { api.prompt("s", "text", id) }
        assertTrue(send("first") is Delivery.Refused)
        assertTrue(accounts.isActive(api))
        assertTrue(send("second") is Delivery.Delivered)
        assertTrue(send("last") is Delivery.Refused)
        accounts.await<AuthState.Credentials>()
        assertEquals(4, received.count { it.endsWith("/prompt") })
        assertEquals(1, committed.size)
        assertEquals(1, serial.get())
    }

    @Test
    fun `SSE expiration closes queued automatic writes and an unexpected replacement cookie also requires sign in`() = runBlocking {
        val accounts = AccountSession(store, this, http)
        val api = accounts.signIn()
        intercept = { request, _ -> if (request.url.encodedPath == "/api/sessions") json(status = 401) else null }
        assertEquals(AppFailure.Unauthorized, runCatching { api.sessionListEvents().first() }.exceptionOrNull())
        accounts.await<AuthState.Credentials>()
        assertEquals(AppFailure.Unauthorized, runCatching { api.ackResult("s", "r") }.exceptionOrNull())
        accounts.submit(email, "example-password")
        val current = accounts.await<AuthState.SignedIn>().api
        intercept = { request, _ ->
            if (request.url.encodedPath == session) MockResponse.Builder()
                .addHeader("Set-Cookie", "bangent_csrf=changed; Path=/").body("{}").build() else null
        }
        assertEquals(AppFailure.Unauthorized, runCatching { current.snapshot("s") }.exceptionOrNull())
        accounts.await<AuthState.Credentials>()
        assertTrue(committed.isEmpty())
        assertFalse(received.any { it.endsWith("/ack") })
    }

    @Test
    fun `offset conflicts still resume but a login conflict on a chunk stops before any further request`() = runBlocking {
        val accounts = AccountSession(store, this, http)
        val api = accounts.signIn()
        val offsets = CopyOnWriteArrayList<String>()
        val size = MAX_ATTACHMENT_CHUNK_BYTES + 1
        val file = pickedFileFromBytes("file", "text/plain", ByteArray(size))
        val start = """{"upload":{"id":"u","size":$size}}"""
        intercept = { request, _ ->
            when (request.method) {
                "POST" -> json(start)
                "GET" -> json(start)
                else -> {
                    offsets += request.headers["upload-offset"].orEmpty()
                    when (offsets.size) {
                        1 -> json("""{"error":{"code":"invalid-attachment"}}""", 409)
                        2, 4 -> json("""{"offset":$MAX_ATTACHMENT_CHUNK_BYTES}""")
                        3 -> json("""{"attachment":{"id":"done"}}""")
                        else -> json("""{"error":{"code":"login-changed"}}""", 409)
                    }
                }
            }
        }
        assertEquals("done", uploadAttachment(api.uploads("s"), file) {}.id)
        val result = runCatching { uploadAttachment(api.uploads("s"), file) {} }
        assertEquals(AppFailure.Unauthorized, result.exceptionOrNull())
        accounts.await<AuthState.Credentials>()
        assertEquals(listOf("0", "0", "$MAX_ATTACHMENT_CHUNK_BYTES", "0", "$MAX_ATTACHMENT_CHUNK_BYTES"), offsets)
        assertEquals(1, received.count { it == "GET $uploads/u" })
        assertEquals(2, received.count { it == "POST $uploads" })
    }

    @Test
    fun `late cookie and stale logout cannot replace or revoke a new login at the same site`() = runBlocking {
        val accounts = AccountSession(store, this, http)
        val old = accounts.signIn()
        val pending = CompletableDeferred<Unit>()
        val release = CountDownLatch(1)
        intercept = { request, id ->
            if (id == 1 && request.url.encodedPath.endsWith("/draft")) {
                pending.complete(Unit)
                release.await(5, TimeUnit.SECONDS)
                MockResponse.Builder().addHeader("Set-Cookie", "bangent_session=late; Path=/").body("{}").build()
            } else null
        }
        val late = async { runCatching { old.saveDraft("s", "old") }.exceptionOrNull() }
        withTimeout(5_000) { pending.await() }
        accounts.signOut(old)
        val current = accounts.signIn()
        release.countDown()
        assertEquals(AppFailure.Unauthorized, late.await())
        accounts.signOut(old)
        current.saveDraft("s", "new")
        assertEquals(1, withTimeout(5_000) { revoked.await() })
        assertEquals(setOf(2), live)
        assertEquals(1, received.count { it.endsWith("/logout") })
        assertEquals(2, received.count { it.endsWith("/draft") })
        assertEquals("new", AccountSession(store, this, http).await<AuthState.SignedIn>().api.snapshot("s").draft)
    }

    @Test
    fun `expired upload offset query stops without appending again and refused logout reports local removal only`() = runBlocking {
        val accounts = AccountSession(store, this, http)
        val api = accounts.signIn()
        intercept = { request, _ ->
            when (request.method) {
                "POST" -> json("""{"upload":{"id":"u","size":1}}""")
                "PATCH" -> json(status = 503)
                else -> json(status = 401)
            }
        }
        val file = pickedFileFromBytes("file", "text/plain", byteArrayOf(1))
        assertEquals(AppFailure.Unauthorized, runCatching { uploadAttachment(api.uploads("s"), file) {} }.exceptionOrNull())
        accounts.await<AuthState.Credentials>()
        assertEquals(1, received.count { it == "PATCH $uploads/u" })
        assertEquals(1, received.count { it == "GET $uploads/u" })
        intercept = { request, _ -> if (request.url.encodedPath.endsWith("/logout")) conflict() else null }
        accounts.submit(email, "example-password")
        accounts.signOut(accounts.await<AuthState.SignedIn>().api)
        withTimeout(5_000) { accounts.auth.first { it is AuthState.Server && it.error == AppFailure.LogoutUnconfirmed } }
        assertTrue(store.load().entries.isEmpty())
        assertTrue(2 in live)
        assertEquals(1, received.count { it.endsWith("/logout") })
    }
}
