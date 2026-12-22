package dev.bangent.app.data

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.CookieJar
import okhttp3.HttpUrl
import okhttp3.OkHttpClient
import java.util.concurrent.TimeUnit

internal class AccountSession(
    private val store: AccountStore,
    private val scope: CoroutineScope,
    http: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .build(),
    private val storageDispatcher: CoroutineDispatcher = Dispatchers.IO,
) {
    // The configured address is also the only destination allowed to receive the password or CSRF header.
    private val http = http.newBuilder().followRedirects(false).retryOnConnectionFailure(false)
        .cookieJar(CookieJar.NO_COOKIES).build()
    private val _auth = MutableStateFlow<AuthState>(AuthState.Loading)
    val auth = _auth.asStateFlow()
    private val _accounts = MutableStateFlow<List<AccountSummary>>(emptyList())
    val accounts = _accounts.asStateFlow()

    @Volatile private var saved = SavedAccounts()
    @Volatile private var seenStrict = emptySet<String>()
    private var active: Connection? = null

    init { restore() }

    fun isActive(api: ApiClient): Boolean = (_auth.value as? AuthState.SignedIn)?.api === api && active?.binding?.active == true

    private fun leave(signOut: Boolean = false) {
        active?.binding?.retire(signOut)
        active = null
    }

    private fun restore() {
        scope.launch {
            try {
                update(withContext(storageDispatcher) { store.load() })
            } catch (failure: Exception) {
                if (failure is CancellationException) throw failure
                _auth.value = AuthState.Accounts(AppFailure.AccountStorage, storageAvailable = false)
                return@launch
            }
            val active = saved.entries.firstOrNull { it.origin == saved.activeOrigin }
            if (active == null) showAccountList() else open(active)
        }
    }

    fun retryStorage() {
        if ((_auth.value as? AuthState.Accounts)?.storageAvailable != false) return
        _auth.value = AuthState.Loading
        restore()
    }

    fun select(origin: String) {
        when (val current = _auth.value) {
            is AuthState.SignedIn -> if (current.baseUrl == origin) return
            is AuthState.Accounts -> if (!current.storageAvailable) return
            else -> return
        }
        saved.entries.firstOrNull { it.origin == origin }?.let { open(it) }
    }

    private fun open(account: SavedAccount) {
        leave()
        _auth.value = AuthState.Loading
        scope.launch {
            try {
                val connection = connection(normalizeInstanceUrl(account.origin), account.cookies)
                authenticate(connection, account)
            } catch (failure: Exception) {
                _auth.value = AuthState.Accounts(failure.asAppFailure())
            }
        }
    }

    fun addAccount() {
        when (val current = _auth.value) {
            is AuthState.SignedIn -> Unit
            is AuthState.Accounts -> if (!current.storageAvailable) return
            else -> return
        }
        leave()
        _auth.value = AuthState.Server()
    }

    fun showAccounts() {
        when (val current = _auth.value) {
            is AuthState.Server -> if (current.busy) return
            is AuthState.Credentials -> if (current.busy) return
            else -> return
        }
        showAccountList()
    }

    private fun showAccountList() {
        _auth.value = if (saved.entries.isEmpty()) AuthState.Server() else AuthState.Accounts()
    }

    fun connect(raw: String) {
        val current = _auth.value as? AuthState.Server ?: return
        if (current.busy) return
        val address = raw.trim()
        _auth.value = AuthState.Server(address, busy = true)
        scope.launch {
            try {
                val url = normalizeInstanceUrl(address)
                val account = saved.entries.firstOrNull { it.origin == originOf(url) }
                val connection = connection(url, account?.cookies.orEmpty())
                connection.api.health()
                authenticate(connection, account)
            } catch (failure: Exception) {
                _auth.value = AuthState.Server(address, error = failure.asAppFailure())
            }
        }
    }

    private suspend fun authenticate(connection: Connection, account: SavedAccount?) {
        if (account != null && connection.binding.hasSession) {
            try {
                signIn(connection, account.email, restored = true)
                return
            } catch (_: AppFailure.Unauthorized) {
                // Only a refused identity, never a transport error, discards a saved sign-in.
            }
        }
        if (account?.cookies?.isNotEmpty() == true) invalidate(account)
        promptLogin(connection.api.baseUrl, account?.email.orEmpty(), expired = account != null)
    }

    private suspend fun promptLogin(origin: HttpUrl, email: String, expired: Boolean) {
        val setup = connection(origin).api.authState().setupRequired
        _auth.value = AuthState.Credentials(
            originOf(origin), setup, email,
            error = AppFailure.Unauthorized.takeIf { expired && !setup },
        )
    }

    fun changeServer() {
        val current = _auth.value as? AuthState.Credentials ?: return
        if (current.busy) return
        _auth.value = AuthState.Server(current.baseUrl)
    }

    fun submit(email: String, password: String) {
        val current = _auth.value as? AuthState.Credentials ?: return
        if (current.busy) return
        _auth.value = current.copy(busy = true, error = null)
        scope.launch {
            var setup = current.setupRequired
            try {
                val connection = connection(normalizeInstanceUrl(current.baseUrl))
                val api = connection.api
                val result = if (setup) api.setup(email.trim(), password) else api.login(email.trim(), password)
                setup = false
                if (!result.user.email.equals(email.trim(), ignoreCase = true)) throw AppFailure.Unauthorized
                signIn(connection, result.user.email, restored = false)
            } catch (failure: Exception) {
                _auth.value = current.copy(setupRequired = setup, error = failure.asAppFailure())
            }
        }
    }

    private suspend fun signIn(connection: Connection, email: String, restored: Boolean) {
        val origin = originOf(connection.api.baseUrl)
        suspend fun verify() {
            val user = connection.api.me().user
            if (user.email.isBlank() || user.email != email) throw AppFailure.Unauthorized
        }
        verify()
        // Legacy compatibility needs two successful identity responses before unlocking, never one missing header.
        if (restored && !connection.binding.issuedGeneration) verify()
        val cookies = connection.binding.bind(email)
        persist { it.withAccount(SavedAccount(origin, email, cookies)) }
        active = connection
        _auth.value = AuthState.SignedIn(origin, email, connection.api)
    }

    fun signOut(api: ApiClient) {
        val current = _auth.value as? AuthState.SignedIn ?: return
        if (current.api !== api || !isActive(api)) return
        leave(signOut = true)
        _auth.value = AuthState.Loading
        scope.launch {
            try {
                persist { it.withoutAccount(current.baseUrl) }
            } catch (failure: Exception) {
                _auth.value = AuthState.Accounts(failure.asAppFailure())
                return@launch
            }
            showAccountList()
            val page = _auth.value
            if (runCatching { api.logout() }.isFailure && _auth.value === page) {
                _auth.value = when (page) {
                    is AuthState.Accounts -> page.copy(error = AppFailure.LogoutUnconfirmed)
                    is AuthState.Server -> page.copy(error = AppFailure.LogoutUnconfirmed)
                    else -> page
                }
            }
        }
    }

    private fun connection(origin: HttpUrl, initial: List<StoredCookie> = emptyList()): Connection {
        val site = originOf(origin)
        lateinit var api: ApiClient
        val binding = LoginBinding(origin, initial,
            requiresGeneration = { site in saved.strictOrigins || site in seenStrict },
            rememberStrict = { rememberStrict(site) },
        ) {
            scope.launch {
                val current = _auth.value as? AuthState.SignedIn ?: return@launch
                if (current.api !== api) return@launch
                leave()
                _auth.value = AuthState.Loading
                try {
                    saved.entries.firstOrNull { it.origin == site }?.let { invalidate(it) }
                    promptLogin(origin, current.email, expired = true)
                } catch (failure: Exception) {
                    _auth.value = AuthState.Accounts(failure.asAppFailure())
                }
            }
        }
        val client = http.newBuilder().addInterceptor(binding::inspect).addNetworkInterceptor(binding::dispatch).build()
        val stream = client.newBuilder().readTimeout(0, TimeUnit.SECONDS).build()
        api = ApiClient(origin, client, stream, { null }) {}
        return Connection(api, binding)
    }

    private suspend fun invalidate(account: SavedAccount) {
        persist { accounts -> accounts.copy(entries = accounts.entries.map {
            if (it.origin == account.origin) SavedAccount(it.origin, it.email, emptyList()) else it
        }) }
    }

    // Late conflicts and account changes share the same encrypted record. Merge on the storage thread.
    @Synchronized
    private fun rememberStrict(origin: String) {
        if (origin in saved.strictOrigins) return
        seenStrict = seenStrict + origin
        try {
            commit { it }
        } catch (_: Exception) {
            throw LoginRejected(AppFailure.AccountStorage)
        }
    }

    @Synchronized
    private fun commit(change: (SavedAccounts) -> SavedAccounts) {
        val next = change(saved).copy(strictOrigins = saved.strictOrigins + seenStrict)
        store.save(next)
        update(next)
    }

    private suspend fun persist(change: (SavedAccounts) -> SavedAccounts) {
        try {
            withContext(storageDispatcher) { commit(change) }
        } catch (failure: Exception) {
            if (failure is CancellationException) throw failure
            throw AppFailure.AccountStorage
        }
    }

    private fun update(next: SavedAccounts) {
        saved = next
        _accounts.value = next.entries.map { AccountSummary(it.origin, it.email) }
    }

    private fun Exception.asAppFailure(): AppFailure {
        if (this is CancellationException) throw this
        return this as? AppFailure ?: AppFailure.Network(message ?: javaClass.simpleName)
    }

    private class Connection(val api: ApiClient, val binding: LoginBinding)
}
