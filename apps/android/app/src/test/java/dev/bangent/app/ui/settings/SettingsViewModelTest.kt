package dev.bangent.app.ui.settings

import android.app.Application
import android.content.Context
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.ViewModelStore
import androidx.lifecycle.viewModelScope
import androidx.test.core.app.ApplicationProvider
import dev.bangent.app.AppContainer
import dev.bangent.app.R
import dev.bangent.app.data.ApiClient
import dev.bangent.app.data.AppLanguage
import dev.bangent.app.data.AppPreferences
import dev.bangent.app.data.ExtensionDto
import dev.bangent.app.data.ModelDto
import dev.bangent.app.data.ThemeMode
import dev.bangent.app.data.ThemePrefs
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.net.ConnectException
import java.util.Locale
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class SettingsViewModelTest {
    private val context: Context
        get() = ApplicationProvider.getApplicationContext()

    private lateinit var initialLocale: Locale
    private val stores = mutableListOf<ViewModelStore>()
    private val viewModelJobs = mutableListOf<Job>()
    private val scopes = mutableListOf<CoroutineScope>()
    private val httpClients = mutableListOf<OkHttpClient>()
    private val latches = mutableListOf<CountDownLatch>()

    @Before
    fun setUp() {
        initialLocale = Locale.getDefault()
        Dispatchers.setMain(UnconfinedTestDispatcher())
        context.getSharedPreferences("bangent", Context.MODE_PRIVATE).edit().clear().commit()
        context.getSharedPreferences("bangent_accounts", Context.MODE_PRIVATE).edit().clear().commit()
    }

    @After
    fun tearDown() {
        latches.forEach { latch -> while (latch.count > 0) latch.countDown() }
        latches.clear()
        stores.forEach { it.clear() }
        stores.clear()
        httpClients.forEach { it.dispatcher.cancelAll() }
        runBlocking {
            withTimeout(5_000) {
                viewModelJobs.forEach { it.cancelAndJoin() }
                viewModelJobs.clear()
                scopes.forEach { it.coroutineContext[Job]?.cancelAndJoin() }
                scopes.clear()
            }
        }
        httpClients.forEach { client ->
            client.dispatcher.executorService.shutdown()
            client.dispatcher.executorService.awaitTermination(5, TimeUnit.SECONDS)
            client.connectionPool.evictAll()
        }
        httpClients.clear()
        Locale.setDefault(initialLocale)
        Dispatchers.resetMain()
    }

    @Test
    fun `initial load populates settings and extensions and saveModel guards concurrency and errors`() = runBlocking {
        val seenRequests = CopyOnWriteArrayList<Pair<String, String>>()
        val modelGate = CountDownLatch(1).also { latches += it }
        val modelStarted = CountDownLatch(1).also { latches += it }
        var failNextModelSave = false

        val api = fakeApi { request ->
            val body = requestBody(request)
            seenRequests += "${request.method} ${request.url.encodedPath}" to body
            when ("${request.method} ${request.url.encodedPath}") {
                "GET /api/settings" -> jsonResponse(
                    request,
                    """{"status":"ready","model":"anthropic/claude-sonnet-4","models":[{"provider":"anthropic","id":"claude-sonnet-4","name":"Claude Sonnet 4"},{"provider":"openai","id":"gpt-5","name":"GPT-5"}],"agentDir":"/data/agent"}""",
                )
                "GET /api/settings/extensions" -> jsonResponse(
                    request,
                    """{"extensions":[{"name":"@bangent/tools","version":"1.0.0"}]}""",
                )
                "PUT /api/settings/model" -> {
                    modelStarted.countDown()
                    modelGate.await(5, TimeUnit.SECONDS)
                    if (failNextModelSave) {
                        jsonResponse(request, """{"error":{"code":"bad-model","message":"Model unavailable"}}""", code = 400)
                    } else {
                        jsonResponse(
                            request,
                            """{"status":"ready","model":"openai/gpt-5","models":[{"provider":"anthropic","id":"claude-sonnet-4","name":"Claude Sonnet 4"},{"provider":"openai","id":"gpt-5","name":"GPT-5"}],"agentDir":"/data/agent"}""",
                        )
                    }
                }
                else -> jsonResponse(request, "{}")
            }
        }

        val vm = createViewModel(api)
        withTimeout(5_000) { vm.state.first { it.settings != null } }

        assertEquals("anthropic/claude-sonnet-4", vm.state.value.settings?.model)
        assertEquals(listOf(ExtensionDto("@bangent/tools", "1.0.0")), vm.state.value.extensions)

        val gpt5 = ModelDto(provider = "openai", id = "gpt-5", name = "GPT-5")
        val sonnet = ModelDto(provider = "anthropic", id = "claude-sonnet-4", name = "Claude Sonnet 4")

        vm.saveModel(gpt5)
        assertTrue(modelStarted.await(5, TimeUnit.SECONDS))
        assertTrue(vm.state.value.modelBusy)

        // Second saveModel while modelBusy is true must be ignored.
        vm.saveModel(sonnet)
        modelGate.countDown()

        withTimeout(5_000) { vm.state.first { !it.modelBusy } }
        assertEquals("openai/gpt-5", vm.state.value.settings?.model)
        assertNull(vm.state.value.modelError)
        assertEquals(
            listOf("""{"provider":"openai","model":"gpt-5"}"""),
            seenRequests.filter { it.first == "PUT /api/settings/model" }.map { it.second },
        )

        // Failure resets modelBusy and surfaces modelError.
        failNextModelSave = true
        vm.saveModel(sonnet)
        withTimeout(5_000) { vm.state.first { !it.modelBusy && it.modelError != null } }
        assertEquals("Model unavailable", vm.state.value.modelError)
    }

    @Test
    fun `extension work state machine enforces mutual exclusion across install and remove`() = runBlocking {
        val seenRequests = CopyOnWriteArrayList<Pair<String, String>>()
        val installStarted = CountDownLatch(1).also { latches += it }
        val releaseInstall = CountDownLatch(1).also { latches += it }
        val removeStarted = CountDownLatch(1).also { latches += it }
        val releaseRemove = CountDownLatch(1).also { latches += it }

        val api = fakeApi { request ->
            val key = "${request.method} ${request.url.encodedPath}"
            val body = requestBody(request)
            seenRequests += key to body
            when (key) {
                "GET /api/settings" -> jsonResponse(request, """{"status":"ready","models":[]}""")
                "GET /api/settings/extensions" -> jsonResponse(request, """{"extensions":[]}""")
                "POST /api/settings/extensions" -> {
                    installStarted.countDown()
                    releaseInstall.await(5, TimeUnit.SECONDS)
                    jsonResponse(request, """{"extensions":[{"name":"@scope/pi-ext","version":"2.1.0"}]}""")
                }
                "DELETE /api/settings/extensions" -> {
                    removeStarted.countDown()
                    releaseRemove.await(5, TimeUnit.SECONDS)
                    jsonResponse(request, """{"error":{"code":"npm-failed","message":"Uninstall failed"}}""", code = 500)
                }
                else -> jsonResponse(request, "{}")
            }
        }

        val vm = createViewModel(api)
        withTimeout(5_000) { vm.state.first { it.settings != null } }

        var installedDone = false
        vm.addExtension("  @scope/pi-ext  ") { installedDone = true }
        assertTrue(installStarted.await(5, TimeUnit.SECONDS))
        assertEquals(ExtensionWork.Installing, vm.state.value.extensionWork)

        // Concurrent remove and second install are both ignored while Installing.
        vm.removeExtension("@scope/pi-ext")
        vm.addExtension("@scope/other") {}
        assertFalse(installedDone)

        releaseInstall.countDown()
        withTimeout(5_000) { vm.state.first { it.extensionWork == null } }

        assertTrue(installedDone)
        assertEquals(listOf(ExtensionDto("@scope/pi-ext", "2.1.0")), vm.state.value.extensions)
        assertEquals(
            listOf("""{"name":"@scope/pi-ext"}"""),
            seenRequests.filter { it.first == "POST /api/settings/extensions" }.map { it.second },
        )
        assertTrue(seenRequests.none { it.first == "DELETE /api/settings/extensions" })

        // Removing blocks concurrent install and recovers cleanly on error.
        vm.removeExtension("@scope/pi-ext")
        assertTrue(removeStarted.await(5, TimeUnit.SECONDS))
        assertEquals(ExtensionWork.Removing, vm.state.value.extensionWork)
        vm.addExtension("@scope/blocked") {}

        releaseRemove.countDown()
        withTimeout(5_000) { vm.state.first { it.extensionWork == null } }

        assertEquals("Uninstall failed", vm.state.value.extensionError)
        assertEquals(1, seenRequests.count { it.first == "POST /api/settings/extensions" })
        assertEquals(1, seenRequests.count { it.first == "DELETE /api/settings/extensions" })
    }

    @Test
    fun `initial load error is captured cleanly`() = runBlocking {
        val api = fakeApi { request ->
            jsonResponse(request, """{"error":{"code":"internal","message":"Settings offline"}}""", code = 503)
        }

        val vm = createViewModel(api)
        withTimeout(5_000) { vm.state.first { it.loadError != null } }
        assertNull(vm.state.value.settings)
        assertEquals("Settings offline", vm.state.value.loadError)
    }

    @Test
    fun `runDiagnostics is non-blocking, guards concurrency, maps errors safely, and supports retry`() = runBlocking {
        val diagStarted = CountDownLatch(1).also { latches += it }
        val releaseDiag = CountDownLatch(1).also { latches += it }
        val diagCalls = CopyOnWriteArrayList<String>()
        var nextDiagBehavior = "ok"

        val api = fakeApi { request ->
            val key = "${request.method} ${request.url.encodedPath}"
            when (key) {
                "GET /api/settings" -> jsonResponse(
                    request,
                    """{"status":"ready","model":"anthropic/claude-sonnet-4","models":[{"provider":"anthropic","id":"claude-sonnet-4"},{"provider":"openai","id":"gpt-5"}]}""",
                )
                "GET /api/settings/extensions" -> jsonResponse(request, """{"extensions":[]}""")
                "PUT /api/settings/model" -> jsonResponse(
                    request,
                    """{"status":"ready","model":"openai/gpt-5","models":[{"provider":"anthropic","id":"claude-sonnet-4"},{"provider":"openai","id":"gpt-5"}]}""",
                )
                "GET /api/settings/diagnostics" -> {
                    diagCalls += nextDiagBehavior
                    when (nextDiagBehavior) {
                        "ok" -> {
                            diagStarted.countDown()
                            releaseDiag.await(5, TimeUnit.SECONDS)
                            jsonResponse(
                                request,
                                """
                                {
                                  "checkedAt": 1733331234567,
                                  "server": {"status": "ok", "latencyMs": 1, "code": "ready"},
                                  "agent": {"status": "ok", "latencyMs": 12, "code": "ready"},
                                  "sandbox": {"status": "ok", "mode": "remote", "latencyMs": 8, "code": "remote"},
                                  "model": {"status": "ready", "provider": "anthropic", "model": "claude-sonnet-4", "code": "ready"}
                                }
                                """.trimIndent(),
                            )
                        }
                        "unreachable" -> throw ConnectException("Connection refused")
                        "unauth" -> jsonResponse(request, """{"error":"unauthorized"}""", code = 401)
                        "server-error" -> jsonResponse(request, """{"error":{"code":"boom","message":"sk-secret-must-not-leak"}}""", code = 500)
                        else -> jsonResponse(
                            request,
                            """
                            {
                              "checkedAt": 1733331299999,
                              "server": {"status": "ok", "latencyMs": 2, "code": "ready"},
                              "agent": {"status": "needs-setup", "latencyMs": 15, "code": "needs-setup"},
                              "sandbox": {"status": "ok", "mode": "local", "latencyMs": 0, "code": "local"},
                              "model": {"status": "needs-setup", "provider": null, "model": null, "code": "needs-setup"}
                            }
                            """.trimIndent(),
                        )
                    }
                }
                else -> jsonResponse(request, "{}")
            }
        }

        val vm = createViewModel(api)
        withTimeout(5_000) { vm.state.first { it.settings != null } }

        // Start diagnostics and verify duplicate call is ignored while other settings actions still run.
        vm.runDiagnostics()
        assertTrue(diagStarted.await(5, TimeUnit.SECONDS))
        assertTrue(vm.state.value.diagnosticsBusy)
        vm.runDiagnostics()

        vm.saveModel(ModelDto(provider = "openai", id = "gpt-5"))
        withTimeout(5_000) { vm.state.first { it.settings?.model == "openai/gpt-5" && !it.modelBusy } }
        assertTrue(vm.state.value.diagnosticsBusy)

        releaseDiag.countDown()
        val firstResult = withTimeout(5_000) { vm.state.first { !it.diagnosticsBusy && it.diagnostics != null } }
        assertEquals(1, diagCalls.size)
        assertNull(firstResult.diagnosticsError)
        assertEquals("remote", firstResult.diagnostics?.sandbox?.mode)
        assertEquals("claude-sonnet-4", firstResult.diagnostics?.model?.model)

        // Network unreachable maps to safe typed DiagnosticsError while preserving previous report.
        nextDiagBehavior = "unreachable"
        vm.runDiagnostics()
        val unreachable = withTimeout(5_000) { vm.state.first { !it.diagnosticsBusy && it.diagnosticsError != null } }
        assertEquals(DiagnosticsError.Unreachable, unreachable.diagnosticsError)
        assertEquals(1733331234567L, unreachable.diagnostics?.checkedAt)

        // 401 maps to Unauthorized.
        nextDiagBehavior = "unauth"
        vm.runDiagnostics()
        val unauth = withTimeout(5_000) { vm.state.first { !it.diagnosticsBusy && it.diagnosticsError == DiagnosticsError.Unauthorized } }
        assertEquals(DiagnosticsError.Unauthorized, unauth.diagnosticsError)

        // 500 maps to Failed (never leaks raw message).
        nextDiagBehavior = "server-error"
        vm.runDiagnostics()
        val failed = withTimeout(5_000) { vm.state.first { !it.diagnosticsBusy && it.diagnosticsError == DiagnosticsError.Failed } }
        assertEquals(DiagnosticsError.Failed, failed.diagnosticsError)

        // Retry succeeds, clears diagnosticsError, and updates report.
        nextDiagBehavior = "recovered"
        vm.runDiagnostics()
        val recovered = withTimeout(5_000) { vm.state.first { !it.diagnosticsBusy && it.diagnostics?.checkedAt == 1733331299999L } }
        assertNull(recovered.diagnosticsError)
        assertEquals("local", recovered.diagnostics?.sandbox?.mode)
        assertEquals("needs-setup", recovered.diagnostics?.agent?.status)
    }

    @Test
    fun `AppPreferences reads, writes, falls back on unknown theme, and migrates legacy accounts`() {
        val prefs = AppPreferences(context)
        assertEquals(ThemePrefs(ThemeMode.System), prefs.themePrefs())

        prefs.saveTheme(ThemePrefs(ThemeMode.Dark))
        assertEquals(ThemeMode.Dark.name, prefs.themeMode)
        assertEquals(ThemePrefs(ThemeMode.Dark), AppPreferences(context).themePrefs())

        prefs.saveTheme(ThemePrefs(ThemeMode.Light))
        assertEquals(ThemePrefs(ThemeMode.Light), AppPreferences(context).themePrefs())

        prefs.themeMode = "CorruptedThemeValue"
        assertEquals(ThemePrefs(ThemeMode.System), prefs.themePrefs())

        val raw = context.getSharedPreferences("bangent", Context.MODE_PRIVATE)
        raw.edit()
            .putString("instance_url", "https://pi.home.lan:3000/")
            .putString("email", "owner@example.com")
            .putString("cookies", """{"cookies":[]}""")
            .commit()

        val migrated = prefs.legacyAccounts()
        assertEquals("https://pi.home.lan:3000", migrated.activeOrigin)
        assertEquals(1, migrated.entries.size)
        assertEquals("owner@example.com", migrated.entries.single().email)

        prefs.removeLegacyAccounts()
        assertTrue(prefs.legacyAccounts().entries.isEmpty())
    }

    @Test
    fun `AppPreferences persists AppLanguage, migrates locale tags, and falls back on unknown values`() {
        val prefs = AppPreferences(context)
        assertEquals(AppLanguage.System, prefs.appLanguage())

        prefs.saveLanguage(AppLanguage.Chinese)
        assertEquals(AppLanguage.Chinese.name, prefs.appLanguageRaw)
        assertEquals(AppLanguage.Chinese, AppPreferences(context).appLanguage())

        prefs.saveLanguage(AppLanguage.English)
        assertEquals(AppLanguage.English, AppPreferences(context).appLanguage())

        // Legacy or BCP-47 tags migrate cleanly to the corresponding AppLanguage.
        assertEquals(AppLanguage.Chinese, AppLanguage.parse("zh-CN"))
        assertEquals(AppLanguage.Chinese, AppLanguage.parse("zh_CN"))
        assertEquals(AppLanguage.Chinese, AppLanguage.parse("zh-Hans"))
        assertEquals(AppLanguage.English, AppLanguage.parse("en-US"))
        assertEquals(AppLanguage.System, AppLanguage.parse("auto"))
        assertEquals(AppLanguage.System, AppLanguage.parse(""))
        assertEquals(AppLanguage.System, AppLanguage.parse(null))

        prefs.appLanguageRaw = "CorruptedLocale"
        assertEquals(AppLanguage.System, prefs.appLanguage())
    }

    @Test
    fun `AppContainer updates localized strings and preserves AccountViewModelStores across language switches`() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val container = AppContainer(app).also { scopes += it.appScope }
        val api = fakeApi { request -> jsonResponse(request, "{}") }
        val ownerBefore = container.viewModelStoreOwner(api)

        container.setLanguage(AppLanguage.Chinese)
        assertEquals(AppLanguage.Chinese, container.language.value)
        assertEquals("设置", container.text(R.string.settings))
        assertEquals(AppLanguage.Chinese, AppPreferences(app).appLanguage())
        assertSame(ownerBefore, container.viewModelStoreOwner(api))

        container.setLanguage(AppLanguage.English)
        assertEquals(AppLanguage.English, container.language.value)
        assertEquals("Settings", container.text(R.string.settings))
        assertEquals(AppLanguage.English, AppPreferences(app).appLanguage())
        assertSame(ownerBefore, container.viewModelStoreOwner(api))

        container.setLanguage(AppLanguage.System)
        assertEquals(AppLanguage.System, container.language.value)
        assertSame(ownerBefore, container.viewModelStoreOwner(api))
    }

    private fun createViewModel(api: ApiClient): SettingsViewModel {
        val store = ViewModelStore().also { stores += it }
        val factory = object : ViewModelProvider.Factory {
            @Suppress("UNCHECKED_CAST")
            override fun <T : ViewModel> create(modelClass: Class<T>): T = SettingsViewModel(api) as T
        }
        val vm = ViewModelProvider(store, factory)[SettingsViewModel::class.java]
        vm.viewModelScope.coroutineContext[Job]?.let { viewModelJobs += it }
        return vm
    }

    private fun fakeApi(handler: (Request) -> Response): ApiClient {
        val http = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain -> handler(chain.request()) })
            .build()
            .also { httpClients += it }
        return ApiClient("http://host:3000/".toHttpUrl(), http, http, { "csrf" }) {}
    }

    private fun requestBody(request: Request): String {
        val body = request.body ?: return ""
        val buffer = Buffer()
        body.writeTo(buffer)
        return buffer.readUtf8()
    }

    private fun jsonResponse(request: Request, body: String, code: Int = 200): Response =
        Response.Builder()
            .request(request)
            .protocol(Protocol.HTTP_1_1)
            .code(code)
            .message(if (code in 200..299) "OK" else "ERR")
            .body(body.toResponseBody("application/json".toMediaType()))
            .build()
}
