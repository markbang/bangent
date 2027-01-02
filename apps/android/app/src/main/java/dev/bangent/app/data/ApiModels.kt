package dev.bangent.app.data

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

@Serializable
data class HealthDto(val ok: Boolean = false)

@Serializable
data class AuthStateDto(val setupRequired: Boolean = false)

@Serializable
data class UserDto(val email: String = "")

@Serializable
data class UserEnvelope(val user: UserDto = UserDto())

@Serializable
data class LoginBody(val email: String, val password: String)

@Serializable
data class ProjectDto(val id: String = "", val name: String = "", val path: String = "", val isHome: Boolean = false)

@Serializable
data class ProjectsDto(val root: String = "", val projects: List<ProjectDto> = emptyList())

@Serializable
data class ProjectEnvelope(val project: ProjectDto = ProjectDto())

@Serializable
data class CreateProjectBody(val name: String)

@Serializable
data class SessionSummaryDto(
    val id: String = "",
    val title: String = "",
    val project: String = "",
    val archived: Boolean = false,
    val shared: Boolean = false,
    val hasMessages: Boolean = false,
    val running: Boolean = false,
    val updatedAt: Long = 0,
    val cwd: String? = null,
    val result: SessionResultDto? = null,
    val waiting: Boolean = false,
)

@Serializable
data class SessionResultDto(val id: String, val outcome: String)

@Serializable
data class AckResultBody(val resultId: String)

@Serializable
data class SessionsDto(
    val sessions: List<SessionSummaryDto> = emptyList(),
    val nextCursor: String? = null,
    val counts: Map<String, Int> = emptyMap(),
    val archivedCount: Int = 0,
)

@Serializable
data class SessionEnvelope(val session: SessionSummaryDto = SessionSummaryDto())

@Serializable
data class SessionListEvent(
    val type: String = "",
    val sessions: List<SessionSummaryDto>? = null,
    val session: SessionSummaryDto? = null,
    val id: String? = null,
)

@Serializable
data class CreateSessionBody(val project: String? = null)

@Serializable
data class PatchSessionBody(
    val title: String? = null,
    val archived: Boolean? = null,
    val shared: Boolean? = null,
    val project: String? = null,
)

@Serializable
data class HistoryCursorDto(val before: String? = null)

@Serializable
data class HistoryDto(
    val messages: List<JsonObject> = emptyList(),
    val before: String? = null,
)

@Serializable
data class TrustDto(val cwd: String = "", val parent: String? = null)

@Serializable
data class HostDto(val status: String = "stopped", val error: String? = null)

@Serializable
data class QueueDto(val steering: List<String> = emptyList(), val followUp: List<String> = emptyList())

@Serializable
data class RetryDto(val attempt: Int = 0, val maxAttempts: Int = 0, val errorMessage: String = "")

@Serializable
data class BashViewDto(val id: String = "", val command: String = "", val output: String = "")

@Serializable
data class WidgetDto(val lines: List<String> = emptyList(), val placement: String = "aboveEditor")

@Serializable
data class NoticeDto(val id: String = "", val message: String = "", val kind: String = "info")

@Serializable
data class EditorTextDto(val id: String = "", val text: String = "")

@Serializable
data class TurnDto(val timestamp: Long = 0, val durationMs: Long = 0)

@Serializable
data class ViewDto(
    val host: HostDto = HostDto(),
    val messages: List<JsonObject> = emptyList(),
    val streaming: JsonObject? = null,
    val tools: Map<String, JsonObject> = emptyMap(),
    val running: Boolean = false,
    val awaitingResponse: Boolean = false,
    @SerialName("promptReceipts") val promptReceipts: List<String> = emptyList(),
    val queue: QueueDto = QueueDto(),
    val compacting: String? = null,
    val retry: RetryDto? = null,
    val bash: BashViewDto? = null,
    val dialogs: List<JsonObject> = emptyList(),
    val statuses: Map<String, String> = emptyMap(),
    val widgets: Map<String, WidgetDto> = emptyMap(),
    val notices: List<NoticeDto> = emptyList(),
    @SerialName("noticeCount") val noticeCount: Int = 0,
    val editorText: EditorTextDto? = null,
    val turns: List<TurnDto> = emptyList(),
    val state: JsonObject = JsonObject(emptyMap()),
    val resultId: String? = null,
)

@Serializable
data class SnapshotDto(
    val session: SessionSummaryDto = SessionSummaryDto(),
    val draft: String = "",
    val view: ViewDto = ViewDto(),
    val cursor: String? = null,
    val history: HistoryCursorDto = HistoryCursorDto(),
    val trust: TrustDto? = null,
    val traceEpoch: String? = null,
)

@Serializable
data class TraceDetailsDto(val assistants: List<TraceAssistantDto> = emptyList(), val next: Long? = null)

@Serializable
data class TraceAssistantDto(val index: Long, val content: List<JsonObject>)

@Serializable
data class PromptBody(
    val text: String,
    val requestId: String? = null,
    val attachments: List<String> = emptyList(),
    val behavior: String? = null,
    val timeZone: String? = null,
)

@Serializable
data class BashBody(val command: String, val excludeFromContext: Boolean = false, val requestId: String? = null)

@Serializable
data class ForkPointDto(val entryId: String = "", val text: String = "")

@Serializable
data class ForkPointsDto(val messages: List<ForkPointDto> = emptyList())

@Serializable
data class ForkBody(val entryId: String)

@Serializable
data class PromptAnswer(val disposition: String = "started")

@Serializable
data class DraftBody(val draft: String)

@Serializable
data class CompactBody(val instructions: String? = null)

@Serializable
data class TrustBody(val choice: String)

@Serializable
data class ModelBody(val provider: String, val id: String, val thinking: String? = null)

@Serializable
data class ThinkingBody(val level: String)

@Serializable
data class ModelStateDto(val state: JsonObject = JsonObject(emptyMap()))

@Serializable
data class ModelDto(
    val provider: String = "",
    val id: String = "",
    val name: String? = null,
    val contextWindow: Int? = null,
    val thinkingLevels: List<String> = emptyList(),
    val thinkingLevel: String? = null,
)

@Serializable
data class CommandDto(val name: String = "", val description: String? = null, val source: String = "")

@Serializable
data class ChoicesDto(val models: List<ModelDto> = emptyList(), val commands: List<CommandDto> = emptyList())

@Serializable
data class ContextUsageDto(val tokens: Long? = null, val contextWindow: Long = 0, val percent: Double? = null)

@Serializable
data class StatsDto(val tokens: JsonObject? = null, val cost: Double = 0.0, val contextUsage: ContextUsageDto? = null)

@Serializable
data class ToolResultAnswer(
    val content: JsonArray = JsonArray(emptyList()),
    val details: JsonElement? = null,
)

@Serializable
data class DirectoryEntryDto(val name: String = "", val kind: String = "file") {
    val folder: Boolean get() = kind == "folder"
}

@Serializable
data class RecentEditDto(val path: String, val sessionId: String, val title: String)

@Serializable
data class DirectoryDto(
    val entries: List<DirectoryEntryDto> = emptyList(),
    val recent: List<RecentEditDto> = emptyList(),
)

@Serializable
data class FileListDto(val files: List<String> = emptyList())

@Serializable
data class FileCheckBody(val paths: List<String>)

class PreviewFile(val mediaType: String, val bytes: ByteArray)

@Serializable
data class AttachmentDto(
    val id: String = "",
    val filename: String = "",
    val mediaType: String = "",
    val size: Long = 0,
    val url: String = "",
)

@Serializable
data class BeginUploadBody(val filename: String, val mediaType: String, val size: Long)

@Serializable
data class UploadDto(val id: String = "", val filename: String = "", val mediaType: String = "", val size: Long = 0, val offset: Long = 0)

@Serializable
data class UploadAnswerDto(val upload: UploadDto = UploadDto(), val attachment: AttachmentDto? = null)

@Serializable
data class ChunkAnswerDto(val offset: Long = 0, val attachment: AttachmentDto? = null)

@Serializable
data class SettingsDto(
    val status: String = "",
    val model: String? = null,
    val models: List<ModelDto> = emptyList(),
    val agentDir: String = "",
    val error: String? = null,
)

@Serializable
data class DefaultModelBody(val provider: String, val model: String)

@Serializable
data class ExtensionDto(val name: String = "", val version: String = "")

@Serializable
data class ExtensionsDto(val extensions: List<ExtensionDto> = emptyList())

@Serializable
data class ExtensionBody(val name: String)

@Serializable
data class DiagnosticsServerDto(
    val status: String = "unknown",
    val latencyMs: Long = 0,
    val code: String = "unknown",
)

@Serializable
data class DiagnosticsAgentDto(
    val status: String = "unknown",
    val latencyMs: Long = 0,
    val code: String = "unknown",
)

@Serializable
data class DiagnosticsSandboxDto(
    val status: String = "unknown",
    val mode: String = "unknown",
    val latencyMs: Long = 0,
    val code: String = "unknown",
)

@Serializable
data class DiagnosticsModelDto(
    val status: String = "unknown",
    val provider: String? = null,
    val model: String? = null,
    val code: String = "unknown",
)

@Serializable
data class DiagnosticsReportDto(
    val checkedAt: Long = 0,
    val server: DiagnosticsServerDto = DiagnosticsServerDto(),
    val agent: DiagnosticsAgentDto = DiagnosticsAgentDto(),
    val sandbox: DiagnosticsSandboxDto = DiagnosticsSandboxDto(),
    val model: DiagnosticsModelDto = DiagnosticsModelDto(),
)

@Serializable
data class TokenTotalsDto(
    val input: Long = 0,
    val output: Long = 0,
    val cacheRead: Long = 0,
    val cacheWrite: Long = 0,
    val total: Long = 0,
)

@Serializable
data class UsageTotalsDto(val tokens: TokenTotalsDto = TokenTotalsDto(), val cost: Double = 0.0, val calls: Long = 0)

@Serializable
data class UsageDayDto(val date: String = "", val tokens: TokenTotalsDto = TokenTotalsDto(), val cost: Double = 0.0, val calls: Long = 0)

@Serializable
data class ModelUsageDto(
    val provider: String = "",
    val model: String = "",
    val tokens: TokenTotalsDto = TokenTotalsDto(),
    val cost: Double = 0.0,
    val calls: Long = 0,
)

@Serializable
data class ProjectUsageDto(val project: String = "", val tokens: TokenTotalsDto = TokenTotalsDto(), val cost: Double = 0.0, val calls: Long = 0)

@Serializable
data class UsageReportDto(
    val timeZone: String = "",
    val from: String = "",
    val to: String = "",
    val total: UsageTotalsDto = UsageTotalsDto(),
    val days: List<UsageDayDto> = emptyList(),
    val models: List<ModelUsageDto> = emptyList(),
    val projects: List<ProjectUsageDto> = emptyList(),
)
