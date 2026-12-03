package dev.bangent.app.ui.chat

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import dev.bangent.app.AppContainer
import dev.bangent.app.data.ApiClient
import dev.bangent.app.data.AppFailure
import dev.bangent.app.data.AppPreferences
import dev.bangent.app.data.ChatReducer
import dev.bangent.app.data.ChoicesDto
import dev.bangent.app.data.HostDto
import dev.bangent.app.data.ModelStateDto
import dev.bangent.app.data.StatsDto
import dev.bangent.app.data.TrustDto
import dev.bangent.app.data.ViewDto
import dev.bangent.app.data.obj
import dev.bangent.app.data.string
import dev.bangent.app.data.toolResultText
import dev.bangent.app.data.with
import dev.bangent.app.data.cursorStart
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject

data class ChatUiState(
    val loading: Boolean = true,
    val view: ViewDto = ViewDto(host = HostDto(status = "starting")),
    val title: String = "",
    val project: String = "",
    val draft: String = "",
    val trust: TrustDto? = null,
    val choices: ChoicesDto? = null,
    val stats: StatsDto? = null,
    val error: String? = null,
    val deleted: Boolean = false,
    val historyBefore: String? = null,
    val loadingEarlier: Boolean = false,
) {
    val running: Boolean get() = view.running
    val awaitingResponse: Boolean get() = view.awaitingResponse
    val model: String? get() = view.state.obj("model")?.let { it.string("id") ?: it.string("name") }
    val modelName: String? get() = view.state.obj("model")?.let { it.string("name") ?: it.string("id") }
    val provider: String? get() = view.state.obj("model")?.string("provider")
    val thinkingLevel: String? get() = view.state.string("thinkingLevel")

    /** Pi's index of the first loaded message, so transcript ids stay put when an earlier page is prepended. */
    val base: Long get() = cursorStart(historyBefore)
}

/** What the chat screen can ask for; the screen itself holds no session state. */
interface ChatActions {
    fun loadEarlier()
    fun onDraftChange(text: String)
    fun send(text: String)
    fun abort()
    fun trust(choice: String)
    fun answerValue(dialogId: String, value: String)
    fun answerConfirmed(dialogId: String, confirmed: Boolean)
    fun cancelDialog(dialogId: String)
    fun loadChoices()
    fun selectModel(provider: String, modelId: String)
    fun selectThinking(level: String)
    /** `quiet` for a refresh nobody asked for: a failure then stays out of the way. */
    fun loadStats(quiet: Boolean = false)
    fun rename(title: String)
    fun archive(archived: Boolean)
    fun delete()
    fun compact()
    fun dismissError()
    suspend fun loadToolResult(callId: String): String?
}

class ChatViewModel(
    private val container: AppContainer,
    private val sessionId: String,
) : ViewModel(), ChatActions {
    private val _state = MutableStateFlow(ChatUiState())
    val state: StateFlow<ChatUiState> = _state.asStateFlow()

    private val api: ApiClient? get() = container.api
    private var cursor: String? = null
    private var listenJob: Job? = null
    private var draftJob: Job? = null

    init {
        viewModelScope.launch { refresh() }
    }

    fun refresh() {
        listenJob?.cancel()
        viewModelScope.launch {
            if (loadSnapshot()) startListening()
        }
    }

    private suspend fun loadSnapshot(): Boolean {
        val client = api ?: return false
        _state.update { it.copy(loading = true) }
        try {
            val snapshot = client.snapshot(sessionId)
            cursor = snapshot.cursor
            _state.update {
                it.copy(
                    loading = false,
                    view = snapshot.view,
                    title = snapshot.session.title,
                    project = snapshot.session.project,
                    draft = snapshot.draft,
                    trust = snapshot.trust,
                    historyBefore = snapshot.history.before,
                    error = null,
                )
            }
            return true
        } catch (failure: Throwable) {
            if (failure is CancellationException) throw failure
            val missing = failure is AppFailure.Http && failure.status == 404
            _state.update {
                it.copy(
                    loading = false,
                    error = failure.message ?: "Could not open this chat.",
                    deleted = it.deleted || missing,
                )
            }
            return false
        }
    }

    private fun startListening() {
        val client = api ?: return
        listenJob?.cancel()
        listenJob = viewModelScope.launch {
            var current = cursor
            while (isActive) {
                var reset = false
                try {
                    client.sessionEvents(sessionId, current).collect { event ->
                        if (event.id != null) current = event.id
                        if (event.data.isBlank()) return@collect
                        val record = runCatching {
                            AppPreferences.json.parseToJsonElement(event.data).jsonObject
                        }.getOrNull() ?: return@collect
                        if (record.string("type") == "bangent_reset") throw ResetSignal()
                        _state.update { st -> st.copy(view = ChatReducer.fold(st.view, record).view) }
                    }
                } catch (signal: ResetSignal) {
                    reset = true
                } catch (failure: CancellationException) {
                    throw failure
                } catch (failure: AppFailure) {
                    if (failure is AppFailure.Unauthorized) {
                        _state.update { it.copy(error = "Your session expired. Sign in again.") }
                        return@launch
                    }
                    if (failure is AppFailure.Http && failure.status == 404) {
                        _state.update { it.copy(error = "This chat no longer exists.", deleted = true) }
                        return@launch
                    }
                    if (failure is AppFailure.Http && failure.status == 409) {
                        reset = true
                    } else {
                        delay(1500)
                    }
                }
                if (reset) {
                    loadSnapshot()
                    current = cursor
                }
            }
        }
    }

    override fun loadEarlier() {
        val client = api ?: return
        val before = _state.value.historyBefore ?: return
        if (_state.value.loadingEarlier) return
        _state.update { it.copy(loadingEarlier = true) }
        viewModelScope.launch {
            try {
                val page = client.history(sessionId, before)
                _state.update {
                    it.copy(
                        view = it.view.copy(messages = page.messages + it.view.messages),
                        historyBefore = page.before,
                        loadingEarlier = false,
                    )
                }
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                _state.update {
                    it.copy(loadingEarlier = false, error = failure.message ?: "Could not load earlier messages.")
                }
            }
        }
    }

    override fun onDraftChange(text: String) {
        _state.update { it.copy(draft = text) }
        draftJob?.cancel()
        draftJob = viewModelScope.launch {
            delay(700)
            runCatching { api?.saveDraft(sessionId, text) }
        }
    }

    fun setDraft(text: String) {
        _state.update { it.copy(draft = text) }
    }

    override fun send(text: String) {
        val body = text.trim()
        if (body.isEmpty()) return
        val client = api ?: return
        viewModelScope.launch {
            try {
                client.prompt(sessionId, body, java.util.UUID.randomUUID().toString())
                _state.update { it.copy(draft = "", error = null) }
                runCatching { client.saveDraft(sessionId, "") }
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                _state.update { it.copy(error = failure.message ?: "Could not send that message.") }
            }
        }
    }

    override fun abort() {
        val client = api ?: return
        viewModelScope.launch {
            runCatching { client.abort(sessionId) }
                .onFailure { _state.update { state -> state.copy(error = it.message ?: "Could not stop the run.") } }
        }
    }

    override fun trust(choice: String) {
        val client = api ?: return
        viewModelScope.launch {
            try {
                client.trust(sessionId, choice)
                refresh()
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                _state.update { it.copy(error = failure.message ?: "Could not save that choice.") }
            }
        }
    }

    fun answer(dialogId: String, answer: JsonObject) {
        val client = api ?: return
        _state.update { st -> st.copy(view = st.view.copy(dialogs = st.view.dialogs.filter { it.string("id") != dialogId })) }
        viewModelScope.launch {
            runCatching { client.answerUi(sessionId, dialogId, answer) }
                .onFailure { _state.update { st -> st.copy(error = it.message ?: "Could not answer the request.") } }
        }
    }

    override fun answerValue(dialogId: String, value: String) = answer(dialogId, JsonObject(mapOf("value" to JsonPrimitive(value))))

    override fun answerConfirmed(dialogId: String, confirmed: Boolean) = answer(dialogId, JsonObject(mapOf("confirmed" to JsonPrimitive(confirmed))))

    override fun cancelDialog(dialogId: String) = answer(dialogId, JsonObject(mapOf("cancelled" to JsonPrimitive(true))))

    override fun loadChoices() {
        if (_state.value.choices != null) return
        val client = api ?: return
        viewModelScope.launch {
            try {
                val choices = client.choices(sessionId)
                _state.update { it.copy(choices = choices) }
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                _state.update { it.copy(error = failure.message ?: "Could not load models.") }
            }
        }
    }

    override fun selectModel(provider: String, modelId: String) {
        val client = api ?: return
        viewModelScope.launch {
            try {
                val result = client.setModel(sessionId, provider, modelId, _state.value.thinkingLevel)
                mergeState(result)
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                _state.update { it.copy(error = failure.message ?: "Could not switch models.") }
            }
        }
    }

    override fun selectThinking(level: String) {
        val client = api ?: return
        viewModelScope.launch {
            try {
                val result = client.setThinking(sessionId, level)
                mergeState(result)
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                _state.update { it.copy(error = failure.message ?: "Could not change thinking level.") }
            }
        }
    }

    private fun mergeState(result: ModelStateDto) {
        _state.update { st ->
            var next = st.view
            for ((key, value) in result.state) next = next.copy(state = next.state.with(key, value))
            st.copy(view = next)
        }
    }

    override fun loadStats(quiet: Boolean) {
        val client = api ?: return
        viewModelScope.launch {
            try {
                val stats = client.stats(sessionId)
                _state.update { it.copy(stats = stats) }
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                if (!quiet) _state.update { it.copy(error = failure.message ?: "Could not load usage.") }
            }
        }
    }

    override fun rename(title: String) {
        val client = api ?: return
        val next = title.trim()
        if (next.isEmpty()) return
        viewModelScope.launch {
            try {
                val session = client.renameSession(sessionId, next).session
                _state.update { it.copy(title = session.title) }
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                _state.update { it.copy(error = failure.message ?: "Could not rename this chat.") }
            }
        }
    }

    override fun archive(archived: Boolean) {
        val client = api ?: return
        viewModelScope.launch {
            runCatching { client.archiveSession(sessionId, archived) }
                .onFailure { _state.update { st -> st.copy(error = it.message ?: "Could not archive this chat.") } }
        }
    }

    override fun delete() {
        val client = api ?: return
        viewModelScope.launch {
            try {
                client.deleteSession(sessionId)
                _state.update { it.copy(deleted = true) }
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                _state.update { it.copy(error = failure.message ?: "Could not delete this chat.") }
            }
        }
    }

    override fun dismissError() = _state.update { it.copy(error = null) }

    override suspend fun loadToolResult(callId: String): String? = try {
        val answer = api?.toolResult(sessionId, callId) ?: return null
        toolResultText(answer.content)
    } catch (failure: CancellationException) {
        throw failure
    } catch (failure: Throwable) {
        null
    }

    override fun compact() {
        val client = api ?: return
        viewModelScope.launch {
            runCatching { client.compact(sessionId, null) }
                .onFailure { _state.update { st -> st.copy(error = it.message ?: "Could not compact this chat.") } }
        }
    }

    override fun onCleared() {
        super.onCleared()
        listenJob?.cancel()
        val draft = _state.value.draft
        if (draft.isNotEmpty()) {
            container.appScope.launch { runCatching { api?.saveDraft(sessionId, draft) } }
        }
    }

    class Factory(private val container: AppContainer, private val sessionId: String) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T = ChatViewModel(container, sessionId) as T
    }
}

private class ResetSignal : Exception()
