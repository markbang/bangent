package dev.bangent.app.data

import dev.bangent.app.R
import dev.bangent.app.ui.settings.DiagnosticsError
import dev.bangent.app.ui.settings.DiagnosticsRowId
import dev.bangent.app.ui.settings.DiagnosticsTone
import dev.bangent.app.ui.settings.buildDiagnosticsRows
import dev.bangent.app.ui.settings.diagnosticsErrorOf
import dev.bangent.app.ui.settings.formatDiagnosticsTime
import kotlinx.coroutines.runBlocking
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import okhttp3.ConnectionSpec
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class DiagnosticsApiTest {
    private val servers = mutableListOf<MockWebServer>()
    private val httpClients = mutableListOf<OkHttpClient>()

    @After
    fun tearDown() {
        httpClients.forEach { it.dispatcher.cancelAll() }
        servers.forEach { runCatching { it.close() } }
        servers.clear()
        httpClients.forEach { client ->
            client.dispatcher.executorService.shutdown()
            client.dispatcher.executorService.awaitTermination(5, TimeUnit.SECONDS)
            client.connectionPool.evictAll()
        }
        httpClients.clear()
    }

    @Test
    fun `diagnostics decodes full contract payload and ignores unknown extra fields`() = runBlocking {
        val seenPaths = mutableListOf<String>()
        val server = startServer { request ->
            seenPaths += "${request.method} ${request.url.encodedPath}"
            MockResponse.Builder()
                .code(200)
                .addHeader("Content-Type", "application/json; charset=utf-8")
                .addHeader("Cache-Control", "no-store")
                .body(
                    """
                    {
                      "checkedAt": 1733331234567,
                      "server": { "status": "ok", "latencyMs": 1, "code": "ready", "extraField": "ignored" },
                      "agent": { "status": "ok", "latencyMs": 12, "code": "ready" },
                      "sandbox": { "status": "ok", "mode": "remote", "latencyMs": 8, "code": "remote" },
                      "model": { "status": "ready", "provider": "anthropic", "model": "claude-sonnet-4", "code": "ready" },
                      "futureSection": { "enabled": true }
                    }
                    """.trimIndent(),
                )
                .build()
        }

        val api = createClient(server)
        val report = api.diagnostics()

        assertEquals(listOf("GET /api/settings/diagnostics"), seenPaths)
        assertEquals(1733331234567L, report.checkedAt)
        assertEquals(DiagnosticsServerDto(status = "ok", latencyMs = 1L, code = "ready"), report.server)
        assertEquals(DiagnosticsAgentDto(status = "ok", latencyMs = 12L, code = "ready"), report.agent)
        assertEquals(DiagnosticsSandboxDto(status = "ok", mode = "remote", latencyMs = 8L, code = "remote"), report.sandbox)
        assertEquals(
            DiagnosticsModelDto(status = "ready", provider = "anthropic", model = "claude-sonnet-4", code = "ready"),
            report.model,
        )
    }

    @Test
    fun `diagnostics tolerates missing fields and unknown enum values without crashing`() = runBlocking {
        val server = startServer {
            MockResponse.Builder()
                .code(200)
                .addHeader("Content-Type", "application/json")
                .body(
                    """
                    {
                      "checkedAt": 1733331234567,
                      "server": { "status": "degraded", "latencyMs": -5, "code": "future-code" },
                      "agent": { "status": "mystery", "latencyMs": 20, "code": "unrecognized" },
                      "sandbox": { "status": "weird", "mode": "hybrid", "latencyMs": 15, "code": "other" },
                      "model": { "status": "booting", "provider": null, "model": null, "code": "new-code" }
                    }
                    """.trimIndent(),
                )
                .build()
        }

        val report = createClient(server).diagnostics()
        val rows = buildDiagnosticsRows(report)

        assertEquals(4, rows.size)
        assertEquals(DiagnosticsRowId.Server, rows[0].id)
        assertEquals(R.string.diagnostics_status_unknown, rows[0].statusRes)
        assertEquals(DiagnosticsTone.Muted, rows[0].tone)
        assertEquals(0L, rows[0].latencyMs)

        assertEquals(DiagnosticsRowId.Agent, rows[1].id)
        assertEquals(R.string.diagnostics_status_unknown, rows[1].statusRes)
        assertEquals(DiagnosticsTone.Muted, rows[1].tone)
        assertNull(rows[1].reasonRes)
        assertEquals(20L, rows[1].latencyMs)

        assertEquals(DiagnosticsRowId.Sandbox, rows[2].id)
        assertEquals(R.string.diagnostics_status_unknown, rows[2].statusRes)
        assertEquals(R.string.diagnostics_mode_unknown, rows[2].modeRes)
        assertEquals(DiagnosticsTone.Muted, rows[2].tone)
        assertNull(rows[2].reasonRes)

        assertEquals(DiagnosticsRowId.Model, rows[3].id)
        assertEquals(R.string.diagnostics_status_unknown, rows[3].statusRes)
        assertEquals(R.string.diagnostics_status_unknown, rows[3].reasonRes)
        assertNull(rows[3].modelRef)
    }

    @Test
    fun `diagnostics maps malformed JSON to AppFailure Network and 401 to Unauthorized`() = runBlocking {
        val unauthorizedCalls = AtomicInteger(0)
        var mode = "malformed"
        val server = startServer {
            when (mode) {
                "malformed" -> MockResponse.Builder().code(200).body("{not valid json").build()
                else -> MockResponse.Builder().code(401).body("""{"error":"unauthorized"}""").build()
            }
        }
        val api = createClient(server) { unauthorizedCalls.incrementAndGet() }

        val malformedError = runCatching { api.diagnostics() }.exceptionOrNull()
        assertTrue("Expected AppFailure.Network, got $malformedError", malformedError is AppFailure.Network)
        assertEquals(DiagnosticsError.Failed, diagnosticsErrorOf(malformedError!!))
        assertEquals(0, unauthorizedCalls.get())

        mode = "unauth"
        val unauthError = runCatching { api.diagnostics() }.exceptionOrNull()
        assertTrue("Expected AppFailure.Http(401), got $unauthError", unauthError is AppFailure.Http && unauthError.status == 401)
        assertEquals(DiagnosticsError.Unauthorized, diagnosticsErrorOf(unauthError!!))
        assertEquals(1, unauthorizedCalls.get())
    }

    @Test
    fun `buildDiagnosticsRows maps every degraded status, mode, code, and formats checkedAt`() {
        val degraded = DiagnosticsReportDto(
            checkedAt = 0L,
            server = DiagnosticsServerDto(status = "ok", latencyMs = 2L, code = "ready"),
            agent = DiagnosticsAgentDto(status = "needs-setup", latencyMs = 14L, code = "needs-setup"),
            sandbox = DiagnosticsSandboxDto(status = "unreachable", mode = "remote", latencyMs = 2500L, code = "timeout"),
            model = DiagnosticsModelDto(status = "unavailable", provider = " ", model = "", code = "pi-unavailable"),
        )
        val rows = buildDiagnosticsRows(degraded)
        assertEquals(DiagnosticsTone.Ok, rows[0].tone)
        assertEquals(R.string.diagnostics_status_needs_setup, rows[1].statusRes)
        assertEquals(DiagnosticsTone.Warn, rows[1].tone)
        assertEquals(R.string.diagnostics_code_no_model, rows[1].reasonRes)

        assertEquals(R.string.diagnostics_status_unreachable, rows[2].statusRes)
        assertEquals(DiagnosticsTone.Bad, rows[2].tone)
        assertEquals(R.string.diagnostics_mode_remote, rows[2].modeRes)
        assertEquals(R.string.diagnostics_code_timeout, rows[2].reasonRes)
        assertEquals(2500L, rows[2].latencyMs)

        assertEquals(R.string.diagnostics_status_unavailable, rows[3].statusRes)
        assertEquals(DiagnosticsTone.Bad, rows[3].tone)
        assertEquals(R.string.diagnostics_code_pi_unavailable, rows[3].reasonRes)
        assertNull(rows[3].modelRef)

        val localSandbox = DiagnosticsReportDto(
            checkedAt = 1_733_331_234_567L,
            server = DiagnosticsServerDto(status = "ok", latencyMs = 1L, code = "ready"),
            agent = DiagnosticsAgentDto(status = "unreachable", latencyMs = 30L, code = "agent-unreachable"),
            sandbox = DiagnosticsSandboxDto(status = "ok", mode = "local", latencyMs = 0L, code = "local"),
            model = DiagnosticsModelDto(status = "needs-setup", provider = null, model = null, code = "needs-setup"),
        )
        val localRows = buildDiagnosticsRows(localSandbox)
        assertEquals(R.string.diagnostics_code_agent_unreachable, localRows[1].reasonRes)
        assertEquals(DiagnosticsTone.Bad, localRows[1].tone)
        assertEquals(R.string.diagnostics_mode_local, localRows[2].modeRes)
        assertEquals(DiagnosticsTone.Ok, localRows[2].tone)
        assertNull(localRows[2].reasonRes)
        assertEquals(R.string.diagnostics_status_needs_setup, localRows[3].statusRes)
        assertEquals(R.string.diagnostics_code_no_model, localRows[3].reasonRes)

        assertEquals("", formatDiagnosticsTime(0L, Locale.US, TimeZone.getTimeZone("UTC")))
        assertEquals("16:53:54", formatDiagnosticsTime(1_733_331_234_567L, Locale.US, TimeZone.getTimeZone("UTC")))

        assertEquals(DiagnosticsError.Unreachable, diagnosticsErrorOf(AppFailure.Unreachable))
        assertEquals(DiagnosticsError.Unauthorized, diagnosticsErrorOf(AppFailure.Unauthorized))
        assertEquals(DiagnosticsError.RateLimited, diagnosticsErrorOf(AppFailure.Http(429, "rate-limited", "Slow down")))
        assertEquals(DiagnosticsError.Failed, diagnosticsErrorOf(AppFailure.Http(500, "internal", "sk-secret-token")))
    }

    private fun startServer(handler: (RecordedRequest) -> MockResponse): MockWebServer =
        MockWebServer().apply {
            dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse = handler(request)
            }
            start()
            servers += this
        }

    private fun createClient(server: MockWebServer, onUnauthorized: () -> Unit = {}): ApiClient {
        val http = OkHttpClient.Builder().connectionSpecs(listOf(ConnectionSpec.CLEARTEXT)).build().also { httpClients += it }
        return ApiClient(server.url("/"), http, http, { "csrf" }, onUnauthorized)
    }
}
