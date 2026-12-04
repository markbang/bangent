package dev.bangent.app.ui.settings

import androidx.annotation.StringRes
import dev.bangent.app.R
import dev.bangent.app.data.AppFailure
import dev.bangent.app.data.DiagnosticsAgentDto
import dev.bangent.app.data.DiagnosticsModelDto
import dev.bangent.app.data.DiagnosticsReportDto
import dev.bangent.app.data.DiagnosticsSandboxDto
import dev.bangent.app.data.DiagnosticsServerDto
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

enum class DiagnosticsTone { Ok, Warn, Bad, Muted }

enum class DiagnosticsRowId(val tag: String) {
    Server("server"),
    Agent("agent"),
    Sandbox("sandbox"),
    Model("model"),
}

enum class DiagnosticsError(@param:StringRes val messageRes: Int) {
    Unreachable(R.string.diagnostics_error_unreachable),
    Unauthorized(R.string.session_expired),
    RateLimited(R.string.error_rate_limited),
    Failed(R.string.diagnostics_error_failed),
}

data class DiagnosticsRowSpec(
    val id: DiagnosticsRowId,
    @param:StringRes val labelRes: Int,
    @param:StringRes val statusRes: Int,
    val tone: DiagnosticsTone,
    val rawStatus: String,
    @param:StringRes val modeRes: Int? = null,
    @param:StringRes val reasonRes: Int? = null,
    val modelRef: String? = null,
    val latencyMs: Long? = null,
)

internal fun diagnosticsErrorOf(failure: Throwable): DiagnosticsError = when {
    failure is AppFailure.Unreachable -> DiagnosticsError.Unreachable
    failure is AppFailure.Unauthorized -> DiagnosticsError.Unauthorized
    failure is AppFailure.Http && failure.status == 401 -> DiagnosticsError.Unauthorized
    failure is AppFailure.Http && (failure.status == 429 || failure.code == "rate-limited") -> DiagnosticsError.RateLimited
    else -> DiagnosticsError.Failed
}

internal fun buildDiagnosticsRows(report: DiagnosticsReportDto): List<DiagnosticsRowSpec> = listOf(
    serverRow(report.server),
    agentRow(report.agent),
    sandboxRow(report.sandbox),
    modelRow(report.model),
)

private fun serverRow(server: DiagnosticsServerDto): DiagnosticsRowSpec {
    val (statusRes, tone) = when (server.status) {
        "ok" -> R.string.diagnostics_status_ok to DiagnosticsTone.Ok
        else -> R.string.diagnostics_status_unknown to DiagnosticsTone.Muted
    }
    return DiagnosticsRowSpec(
        id = DiagnosticsRowId.Server,
        labelRes = R.string.diagnostics_server,
        statusRes = statusRes,
        tone = tone,
        rawStatus = server.status,
        latencyMs = server.latencyMs.coerceAtLeast(0L),
    )
}

private fun agentRow(agent: DiagnosticsAgentDto): DiagnosticsRowSpec {
    val (statusRes, tone) = when (agent.status) {
        "ok" -> R.string.diagnostics_status_ok to DiagnosticsTone.Ok
        "needs-setup" -> R.string.diagnostics_status_needs_setup to DiagnosticsTone.Warn
        "unreachable" -> R.string.diagnostics_status_unreachable to DiagnosticsTone.Bad
        else -> R.string.diagnostics_status_unknown to DiagnosticsTone.Muted
    }
    val reasonRes = when (agent.code) {
        "ready" -> null
        "needs-setup" -> R.string.diagnostics_code_no_model
        "pi-unavailable" -> R.string.diagnostics_code_pi_unavailable
        "agent-unreachable" -> R.string.diagnostics_code_agent_unreachable
        "timeout" -> R.string.diagnostics_code_timeout
        else -> null
    }
    return DiagnosticsRowSpec(
        id = DiagnosticsRowId.Agent,
        labelRes = R.string.diagnostics_agent,
        statusRes = statusRes,
        tone = tone,
        rawStatus = agent.status,
        reasonRes = reasonRes,
        latencyMs = agent.latencyMs.coerceAtLeast(0L),
    )
}

private fun sandboxRow(sandbox: DiagnosticsSandboxDto): DiagnosticsRowSpec {
    val (statusRes, tone) = when (sandbox.status) {
        "ok" -> R.string.diagnostics_status_ok to DiagnosticsTone.Ok
        "unreachable" -> R.string.diagnostics_status_unreachable to DiagnosticsTone.Bad
        else -> R.string.diagnostics_status_unknown to DiagnosticsTone.Muted
    }
    val modeRes = when (sandbox.mode) {
        "remote" -> R.string.diagnostics_mode_remote
        "local" -> R.string.diagnostics_mode_local
        else -> R.string.diagnostics_mode_unknown
    }
    val reasonRes = when (sandbox.code) {
        "remote", "local" -> null
        "sandbox-unreachable" -> R.string.diagnostics_code_sandbox_unreachable
        "agent-unreachable" -> R.string.diagnostics_code_agent_unreachable
        "timeout" -> R.string.diagnostics_code_timeout
        else -> null
    }
    return DiagnosticsRowSpec(
        id = DiagnosticsRowId.Sandbox,
        labelRes = R.string.diagnostics_sandbox,
        statusRes = statusRes,
        tone = tone,
        rawStatus = sandbox.status,
        modeRes = modeRes,
        reasonRes = reasonRes,
        latencyMs = sandbox.latencyMs.coerceAtLeast(0L),
    )
}

private fun modelRow(model: DiagnosticsModelDto): DiagnosticsRowSpec {
    val (statusRes, tone) = when (model.status) {
        "ready" -> R.string.diagnostics_status_ready to DiagnosticsTone.Ok
        "needs-setup" -> R.string.diagnostics_status_needs_setup to DiagnosticsTone.Warn
        "unavailable" -> R.string.diagnostics_status_unavailable to DiagnosticsTone.Bad
        else -> R.string.diagnostics_status_unknown to DiagnosticsTone.Muted
    }
    val provider = model.provider?.trim().orEmpty()
    val modelId = model.model?.trim().orEmpty()
    val modelRef = if (model.status == "ready" && provider.isNotEmpty() && modelId.isNotEmpty()) {
        "$provider/$modelId"
    } else {
        null
    }
    val reasonRes = if (modelRef != null) {
        null
    } else {
        when (model.code) {
            "ready", "needs-setup" -> R.string.diagnostics_code_no_model
            "pi-unavailable" -> R.string.diagnostics_code_pi_unavailable
            "agent-unreachable" -> R.string.diagnostics_code_agent_unreachable
            else -> R.string.diagnostics_status_unknown
        }
    }
    return DiagnosticsRowSpec(
        id = DiagnosticsRowId.Model,
        labelRes = R.string.diagnostics_model,
        statusRes = statusRes,
        tone = tone,
        rawStatus = model.status,
        reasonRes = reasonRes,
        modelRef = modelRef,
    )
}

internal fun formatDiagnosticsTime(
    timestampMs: Long,
    locale: Locale = Locale.getDefault(),
    timeZone: TimeZone = TimeZone.getDefault(),
): String {
    if (timestampMs <= 0L) return ""
    val formatter = SimpleDateFormat("HH:mm:ss", locale)
    formatter.timeZone = timeZone
    return formatter.format(Date(timestampMs))
}
