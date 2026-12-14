package dev.bangent.app.data

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull

data class FoldResult(val view: ViewDto, val reset: Boolean = false, val movedTo: String? = null)

/** Folds one Pi/bangent record into a session view, mirroring the web client's reducer. */
object ChatReducer {
    private val dialogMethods = setOf("select", "confirm", "input", "editor")
    private const val maxNotices = 3

    fun fold(view: ViewDto, record: JsonObject): FoldResult {
        val type = record.string("type") ?: record.string("method") ?: return FoldResult(view)
        return when (type) {
            "agent_start" -> FoldResult(view.copy(running = true, resultId = null, awaitingResponse = !view.running || view.awaitingResponse))
            "agent_settled" -> FoldResult(
                view.copy(
                    resultId = record.string("resultId"),
                    running = false,
                    awaitingResponse = false,
                    retry = null,
                    streaming = null,
                    tools = view.tools.filterValues { it.bool("running") == true },
                ),
            )

            "message_start" -> {
                val message = record.obj("message")
                if (message?.string("role") != "assistant") FoldResult(view)
                else FoldResult(view.copy(streaming = message, awaitingResponse = view.awaitingResponse && !hasVisibleOutput(message)))
            }

            "message_update" -> {
                val event = record.obj("assistantMessageEvent") ?: record.obj("event")
                val next = if (event == null) view else applyDelta(view, event)
                val streaming = next.streaming
                FoldResult(if (next.awaitingResponse && streaming != null && hasVisibleOutput(streaming)) next.copy(awaitingResponse = false) else next)
            }

            "message_end" -> {
                val message = record.obj("message") ?: return FoldResult(view)
                val assistant = message.string("role") == "assistant"
                FoldResult(
                    view.copy(
                        resultId = record.string("resultId") ?: view.resultId,
                        awaitingResponse = view.awaitingResponse && !(assistant && hasVisibleOutput(message)),
                        streaming = if (assistant) null else view.streaming,
                        messages = view.messages + message,
                    ),
                )
            }

            "tool_execution_start" -> FoldResult(
                view.copy(
                    awaitingResponse = false,
                    tools = view.tools + (record.string("toolCallId").orEmpty() to toolRun(record, running = true)),
                ),
            )

            "tool_execution_update" -> {
                val id = record.string("toolCallId").orEmpty()
                val run = view.tools[id] ?: toolRun(record, running = true)
                val updated = run.with("partialResult", record["partialResult"] ?: JsonNull)
                FoldResult(view.copy(tools = view.tools + (id to updated)))
            }

            "tool_execution_end" -> {
                val id = record.string("toolCallId").orEmpty()
                val run = view.tools[id] ?: toolRun(record, running = true)
                val ended = run
                    .with("running", JsonPrimitive(false))
                    .with("result", record["result"] ?: JsonNull)
                    .with("isError", JsonPrimitive(record.bool("isError") == true))
                val timed = record["durationMs"]?.let { ended.with("durationMs", it) } ?: ended
                FoldResult(view.copy(tools = view.tools + (id to timed)))
            }

            "bangent_prompt_taken" -> FoldResult(
                view.copy(
                    awaitingResponse = view.awaitingResponse || (record.bool("started") == true && !view.running),
                    promptReceipts = (view.promptReceipts + (record.string("requestId") ?: "")).takeLast(64),
                ),
            )

            "queue_update" -> FoldResult(
                view.copy(
                    queue = QueueDto(
                        steering = record.stringList("steering"),
                        followUp = record.stringList("followUp"),
                    ),
                ),
            )

            "session_info_changed" -> {
                val state = if (record["name"] == null || record["name"] is JsonNull) view.state.without("sessionName")
                else view.state.with("sessionName", record["name"]!!)
                FoldResult(view.copy(state = state))
            }

            "thinking_level_changed" -> {
                val level = record["level"] ?: JsonNull
                FoldResult(view.copy(state = view.state.with("thinkingLevel", level)))
            }

            "compaction_start" -> FoldResult(view.copy(compacting = record.string("reason") ?: "manual"))
            "compaction_end" -> {
                val ended = view.copy(compacting = null)
                val error = record.string("errorMessage")
                FoldResult(if (record.bool("aborted") != true && error != null) notice(ended, "Compaction failed: $error", "error") else ended)
            }

            "auto_retry_start" -> FoldResult(
                view.copy(
                    retry = RetryDto(
                        attempt = record.int("attempt") ?: 1,
                        maxAttempts = record.int("maxAttempts") ?: 1,
                        errorMessage = record.string("errorMessage").orEmpty(),
                    ),
                ),
            )

            "auto_retry_end" -> {
                val ended = view.copy(retry = null)
                FoldResult(if (record.bool("success") == true) ended else notice(ended, record.string("finalError") ?: "The model failed after retrying.", "error"))
            }

            "bash_execution_update" -> {
                val bash = view.bash
                FoldResult(if (bash == null) view else view.copy(bash = bash.copy(output = bash.output + (record.string("delta") ?: ""))))
            }

            "extension_error" -> FoldResult(
                notice(
                    view,
                    "${record.string("extensionPath")} (${record.string("event")}): ${record.string("error")}",
                    "error",
                ),
            )

            "extension_ui_request" -> FoldResult(applyUi(view, record))

            "bangent_host" -> {
                val status = record.string("status") ?: "stopped"
                val error = record.string("error")
                var next = view.copy(host = HostDto(status = status, error = error))
                if (status == "exited") {
                    next = next.copy(
                        running = false,
                        awaitingResponse = false,
                        streaming = null,
                        dialogs = emptyList(),
                        bash = null,
                    )
                }
                FoldResult(next)
            }

            "bangent_messages" -> FoldResult(
                view.copy(
                    messages = record.array("messages")?.mapNotNull { it as? JsonObject } ?: view.messages,
                    turns = record.array("turns")?.mapNotNull { it.asTurn() } ?: view.turns,
                ),
            )

            "bangent_state" -> FoldResult(view.copy(state = JsonObject(view.state + record.obj("state").orEmpty())))

            "bangent_ui_closed" -> FoldResult(view.copy(dialogs = view.dialogs.filter { it.string("id") != record.string("id") }))

            "bangent_error" -> FoldResult(notice(view, record.string("message") ?: "Something went wrong.", "error"))

            "bangent_bash" -> FoldResult(
                view.copy(
                    bash = if (record.bool("done") == true) null
                    else BashViewDto(
                        id = record.string("id").orEmpty(),
                        command = record.string("command").orEmpty(),
                        output = "",
                    ),
                ),
            )

            "bangent_turn" -> FoldResult(
                view.copy(
                    turns = view.turns + TurnDto(
                        timestamp = record.long("timestamp") ?: 0,
                        durationMs = record.long("durationMs") ?: 0,
                    ),
                ),
            )

            "bangent_reset" -> FoldResult(view, reset = true)

            "bangent_moved" -> FoldResult(view, movedTo = record.string("sessionId")?.takeIf { it.isNotEmpty() })

            else -> FoldResult(view)
        }
    }

    private fun toolRun(record: JsonObject, running: Boolean): JsonObject = JsonObject(
        mapOf(
            "toolCallId" to JsonPrimitive(record.string("toolCallId").orEmpty()),
            "toolName" to JsonPrimitive(record.string("toolName").orEmpty()),
            "args" to (record["args"] ?: JsonObject(emptyMap())),
            "running" to JsonPrimitive(running),
        ),
    )

    private fun applyDelta(view: ViewDto, event: JsonObject): ViewDto {
        val index = event.int("contentIndex") ?: 0
        val base = view.streaming ?: JsonObject(
            mapOf(
                "role" to JsonPrimitive("assistant"),
                "content" to JsonArray(emptyList()),
                "stopReason" to JsonPrimitive("pending"),
                "timestamp" to JsonPrimitive(System.currentTimeMillis()),
            ),
        )
        fun withBlock(block: JsonObject): JsonObject {
            val content = base.array("content") ?: JsonArray(emptyList())
            val next = if (index < content.size) content.replace(index, block) else JsonArray(content + block)
            return base.with("content", next)
        }
        fun currentBlock(): JsonObject = base.array("content")?.getOrNull(index) as? JsonObject ?: JsonObject(emptyMap())

        return when (event.string("type")) {
            "text_start" -> view.copy(streaming = withBlock(JsonObject(mapOf("type" to JsonPrimitive("text"), "text" to JsonPrimitive("")))))
            "text_delta" -> {
                val text = (currentBlock().string("text") ?: "") + (event.string("delta") ?: "")
                view.copy(streaming = withBlock(JsonObject(mapOf("type" to JsonPrimitive("text"), "text" to JsonPrimitive(text)))))
            }

            "text_end" -> view.copy(
                streaming = withBlock(JsonObject(mapOf("type" to JsonPrimitive("text"), "text" to JsonPrimitive(event.string("content") ?: "")))),
            )

            "thinking_start" -> view.copy(streaming = withBlock(JsonObject(mapOf("type" to JsonPrimitive("thinking"), "thinking" to JsonPrimitive("")))))
            "thinking_delta" -> {
                val thinking = (currentBlock().string("thinking") ?: "") + (event.string("delta") ?: "")
                view.copy(streaming = withBlock(JsonObject(mapOf("type" to JsonPrimitive("thinking"), "thinking" to JsonPrimitive(thinking)))))
            }

            "thinking_end" -> view.copy(
                streaming = withBlock(JsonObject(mapOf("type" to JsonPrimitive("thinking"), "thinking" to JsonPrimitive(event.string("content") ?: "")))),
            )

            "toolcall_start" -> view.copy(
                streaming = withBlock(
                    JsonObject(
                        mapOf(
                            "type" to JsonPrimitive("toolCall"),
                            "id" to (event["id"] ?: JsonPrimitive("")),
                            "name" to (event["toolName"] ?: JsonPrimitive("")),
                            "arguments" to JsonObject(emptyMap()),
                        ),
                    ),
                ),
            )

            "toolcall_end" -> {
                val call = event.obj("toolCall") ?: currentBlock()
                view.copy(streaming = withBlock(call))
            }

            else -> view
        }
    }

    private fun applyUi(view: ViewDto, request: JsonObject): ViewDto {
        val method = request.string("method") ?: return view
        if (method in dialogMethods) {
            val id = request.string("id") ?: return view
            if (view.dialogs.any { it.string("id") == id }) return view
            return view.copy(dialogs = view.dialogs + request)
        }
        return when (method) {
            "notify" -> notice(view, request.string("message").orEmpty(), request.string("notifyType") ?: "info")
            "setStatus" -> {
                val key = request.string("statusKey") ?: return view
                val text = request.string("statusText")
                val statuses = if (text == null) view.statuses - key else view.statuses + (key to text)
                view.copy(statuses = statuses)
            }

            "setWidget" -> {
                val key = request.string("widgetKey") ?: return view
                val lines = request.array("widgetLines")?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull }
                val widgets = if (lines == null) view.widgets - key
                else view.widgets + (key to WidgetDto(lines = lines, placement = request.string("widgetPlacement") ?: "aboveEditor"))
                view.copy(widgets = widgets)
            }

            "setTitle" -> {
                val title = request.string("title") ?: return view
                view.copy(state = view.state.with("sessionName", JsonPrimitive(title)))
            }

            "set_editor_text" -> view.copy(
                editorText = EditorTextDto(id = request.string("id").orEmpty(), text = request.string("text").orEmpty()),
            )

            else -> view
        }
    }

    private fun notice(view: ViewDto, message: String, kind: String): ViewDto {
        val count = view.noticeCount + 1
        val notices = (view.notices + NoticeDto(id = "notice-$count", message = message, kind = kind)).takeLast(maxNotices)
        return view.copy(notices = notices, noticeCount = count)
    }

    private fun hasVisibleOutput(message: JsonObject): Boolean {
        val stopReason = message.string("stopReason")
        if (stopReason == "error" || stopReason == "aborted") return true
        return (message.array("content") ?: JsonArray(emptyList())).any { element ->
            val block = element as? JsonObject ?: return@any false
            when (block.blockType()) {
                "toolCall", "traceSummary", "thinking" -> true
                else -> block.blockText().isNotBlank()
            }
        }
    }

    private fun JsonElement.asTurn(): TurnDto? {
        val obj = this as? JsonObject ?: return null
        return TurnDto(timestamp = obj.long("timestamp") ?: 0, durationMs = obj.long("durationMs") ?: 0)
    }
}
