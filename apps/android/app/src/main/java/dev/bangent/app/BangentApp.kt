package dev.bangent.app

import android.app.Application
import dev.bangent.app.data.ApiClient
import dev.bangent.app.data.AppFailure
import dev.bangent.app.data.AppPreferences
import dev.bangent.app.data.AuthState
import dev.bangent.app.data.PersistentCookieJar
import dev.bangent.app.data.ThemeMode
import dev.bangent.app.data.ThemePrefs
import dev.bangent.app.data.normalizeInstanceUrl
import dev.bangent.app.data.originOf
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import java.util.concurrent.TimeUnit

class BangentApp : Application() {
    lateinit var container: AppContainer

    override fun onCreate() {
        super.onCreate()
        container = AppContainer(this)
    }
}

/**
 * App-wide identity, API and appearance. It holds the one instance URL the app talks to and turns a 401 from any request
 * into the sign-in screen, so screens never have to think about cookie lifetimes.
 */
class AppContainer(private val application: Application) {
    val preferences = AppPreferences(application)

    /** A localized message for a view model, which has no context of its own. */
    fun text(@androidx.annotation.StringRes id: Int, vararg args: Any): String = application.getString(id, *args)

    fun plural(@androidx.annotation.PluralsRes id: Int, count: Int): String = application.resources.getQuantityString(id, count, count)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    val appScope: CoroutineScope get() = scope
    private val cookies = PersistentCookieJar(preferences)

    private val client: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .cookieJar(cookies)
        .build()

    private val streamClient: OkHttpClient = client.newBuilder()
        .readTimeout(0, TimeUnit.SECONDS)
        .build()

    private val _auth = MutableStateFlow<AuthState>(AuthState.Loading)
    val auth: StateFlow<AuthState> = _auth.asStateFlow()

    private val _theme = MutableStateFlow(preferences.themePrefs())
    val theme: StateFlow<ThemePrefs> = _theme.asStateFlow()

    var api: ApiClient? = null
        private set

    private var connectJob: Job? = null

    init {
        val stored = preferences.instanceUrl
        if (stored.isEmpty()) {
            _auth.value = AuthState.Server(email = preferences.email)
        } else {
            connectJob = scope.launch { connectTo(stored, silent = true) }
        }
    }

    fun connect(raw: String) {
        connectJob?.cancel()
        connectJob = scope.launch { connectTo(raw, silent = false) }
    }

    private suspend fun connectTo(raw: String, silent: Boolean) {
        val email = preferences.email
        if (!silent) {
            _auth.value = AuthState.Server(baseUrl = raw.trim(), email = email, busy = true)
        }
        val normalized = try {
            normalizeInstanceUrl(raw)
        } catch (failure: AppFailure) {
            _auth.value = AuthState.Server(baseUrl = raw.trim(), email = email, error = failure)
            return
        }
        val origin = originOf(normalized)
        if (api?.baseUrl != normalized) {
            cookies.clear()
            api = ApiClient(normalized, client, streamClient, { cookies.value(ApiClient.CSRF_COOKIE) }) { onUnauthorized() }
        }
        val client = api ?: return
        preferences.instanceUrl = origin
        try {
            client.health()
            val state = client.authState()
            val me = try {
                client.me()
            } catch (failure: AppFailure.Http) {
                if (failure.status == 401) null else throw failure
            }
            if (me == null) {
                _auth.value = AuthState.Credentials(
                    baseUrl = origin,
                    setupRequired = state.setupRequired,
                    email = preferences.email,
                )
            } else {
                preferences.email = me.user.email
                _auth.value = AuthState.SignedIn(origin, me.user.email)
            }
        } catch (failure: Throwable) {
            if (failure is CancellationException) throw failure
            _auth.value = AuthState.Server(baseUrl = raw.trim(), email = email, error = asFailure(failure))
        }
    }

    fun login(email: String, password: String) {
        val current = _auth.value as? AuthState.Credentials ?: return
        val client = api ?: return
        _auth.value = current.copy(busy = true, error = null)
        scope.launch {
            try {
                val user = client.login(email.trim(), password)
                preferences.email = user.user.email
                _auth.value = AuthState.SignedIn(current.baseUrl, user.user.email)
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                _auth.value = current.copy(busy = false, error = asFailure(failure))
            }
        }
    }

    fun setup(email: String, password: String) {
        val current = _auth.value as? AuthState.Credentials ?: return
        val client = api ?: return
        _auth.value = current.copy(busy = true, error = null)
        scope.launch {
            try {
                val user = client.setup(email.trim(), password)
                preferences.email = user.user.email
                _auth.value = AuthState.SignedIn(current.baseUrl, user.user.email)
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                _auth.value = current.copy(busy = false, error = asFailure(failure))
            }
        }
    }

    fun changeServer() {
        val current = _auth.value
        val baseUrl = when (current) {
            is AuthState.Credentials -> current.baseUrl
            is AuthState.SignedIn -> current.baseUrl
            is AuthState.Server -> current.baseUrl
            AuthState.Loading -> preferences.instanceUrl
        }
        _auth.value = AuthState.Server(baseUrl = baseUrl, email = preferences.email)
    }

    fun signOut() {
        val current = _auth.value as? AuthState.SignedIn ?: return
        val client = api
        _auth.value = AuthState.Credentials(current.baseUrl, setupRequired = false, email = current.email, busy = true)
        scope.launch {
            runCatching { client?.logout() }
            cookies.clear()
            _auth.value = AuthState.Credentials(current.baseUrl, setupRequired = false, email = current.email)
        }
    }

    private fun onUnauthorized() {
        val current = _auth.value as? AuthState.SignedIn ?: return
        cookies.clear()
        _auth.value = AuthState.Credentials(
            baseUrl = current.baseUrl,
            setupRequired = false,
            email = current.email,
            error = AppFailure.Http(401, "unauthorized", "Your session expired. Sign in again."),
        )
    }

    fun setThemeMode(mode: ThemeMode) {
        val next = _theme.value.copy(mode = mode)
        _theme.value = next
        preferences.saveTheme(next)
    }

    private fun asFailure(failure: Throwable): AppFailure = failure as? AppFailure
        ?: AppFailure.Network(failure.message ?: failure.javaClass.simpleName)
}
