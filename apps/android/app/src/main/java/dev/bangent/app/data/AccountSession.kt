package dev.bangent.app.data

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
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
    private val http = http.newBuilder().followRedirects(false).build()
    private val _auth = MutableStateFlow<AuthState>(AuthState.Loading)
    val auth = _auth.asStateFlow()
    private val _accounts = MutableStateFlow<List<AccountSummary>>(emptyList())
    val accounts = _accounts.asStateFlow()

    private var saved = SavedAccounts()
    private var login: Connection? = null

    init { restore() }

    fun isActive(api: ApiClient): Boolean = (_auth.value as? AuthState.SignedIn)?.api === api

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
        login = null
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
        if (account != null && connection.cookies.csrf() != null) {
            val user = try {
                connection.api.me().user
            } catch (failure: AppFailure.Http) {
                if (failure.status != 401) throw failure
                null
            }
            if (user != null) {
                signIn(connection, user.email)
                return
            }
        }
        if (account?.cookies?.isNotEmpty() == true) invalidate(account)
        promptLogin(connection, account?.email.orEmpty(), expired = account != null)
    }

    private suspend fun promptLogin(connection: Connection, email: String, expired: Boolean) {
        connection.cookies.clear()
        val setup = connection.api.authState().setupRequired
        login = connection
        _auth.value = AuthState.Credentials(
            originOf(connection.api.baseUrl), setup, email,
            error = AppFailure.Unauthorized.takeIf { expired && !setup },
        )
    }

    fun changeServer() {
        val current = _auth.value as? AuthState.Credentials ?: return
        if (current.busy) return
        login = null
        _auth.value = AuthState.Server(current.baseUrl)
    }

    fun submit(email: String, password: String) {
        val current = _auth.value as? AuthState.Credentials ?: return
        val connection = login ?: return
        if (current.busy) return
        _auth.value = current.copy(busy = true, error = null)
        scope.launch {
            try {
                val api = connection.api
                val result = if (current.setupRequired) api.setup(email.trim(), password) else api.login(email.trim(), password)
                signIn(connection, result.user.email)
            } catch (failure: Exception) {
                connection.cookies.clear()
                _auth.value = current.copy(error = failure.asAppFailure())
            }
        }
    }

    private suspend fun signIn(connection: Connection, email: String) {
        val origin = originOf(connection.api.baseUrl)
        val cookies = connection.cookies.snapshot()
        if (!cookies.any { it.name == "bangent_session" } || !cookies.any { it.name == ApiClient.CSRF_COOKIE }) {
            throw AppFailure.Network("The server did not issue a login session.")
        }
        persist(saved.withAccount(SavedAccount(origin, email, cookies)))
        login = null
        _auth.value = AuthState.SignedIn(origin, email, connection.api)
    }

    fun signOut() {
        val current = _auth.value as? AuthState.SignedIn ?: return
        _auth.value = AuthState.Loading
        scope.launch {
            try {
                persist(saved.withoutAccount(current.baseUrl))
            } catch (failure: Exception) {
                _auth.value = AuthState.Accounts(failure.asAppFailure())
                return@launch
            }
            showAccountList()
            runCatching { current.api.logout() }
        }
    }

    private fun connection(origin: HttpUrl, initial: List<StoredCookie>): Connection {
        val cookies = AccountCookieJar(origin, initial)
        val client = http.newBuilder().cookieJar(cookies).build()
        val stream = client.newBuilder().readTimeout(0, TimeUnit.SECONDS).build()
        lateinit var api: ApiClient
        api = ApiClient(origin, client, stream, cookies::csrf) {
            scope.launch {
                val current = _auth.value as? AuthState.SignedIn ?: return@launch
                if (current.api !== api) return@launch
                _auth.value = AuthState.Loading
                try {
                    val expired = saved.entries.firstOrNull { it.origin == current.baseUrl }
                    if (expired != null) invalidate(expired)
                    cookies.clear()
                    promptLogin(connection(origin, emptyList()), current.email, expired = true)
                } catch (failure: Exception) {
                    _auth.value = AuthState.Accounts(failure.asAppFailure())
                }
            }
        }
        return Connection(api, cookies)
    }

    private suspend fun invalidate(account: SavedAccount) {
        persist(saved.copy(entries = saved.entries.map {
            if (it.origin == account.origin) SavedAccount(it.origin, it.email, emptyList()) else it
        }))
    }

    private suspend fun persist(next: SavedAccounts) {
        try {
            withContext(storageDispatcher) { store.save(next) }
        } catch (failure: Exception) {
            if (failure is CancellationException) throw failure
            throw AppFailure.AccountStorage
        }
        update(next)
    }

    private fun update(next: SavedAccounts) {
        saved = next
        _accounts.value = next.entries.map { AccountSummary(it.origin, it.email) }
    }

    private fun Exception.asAppFailure(): AppFailure {
        if (this is CancellationException) throw this
        return this as? AppFailure ?: AppFailure.Network(message ?: javaClass.simpleName)
    }

    private class Connection(val api: ApiClient, val cookies: AccountCookieJar)
}
