package dev.bangent.app.ui.chat

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import dev.bangent.app.AppContainer
import dev.bangent.app.data.ApiClient
import dev.bangent.app.data.AppFailure
import dev.bangent.app.data.ChatReducer
import dev.bangent.app.data.ChoicesDto
import dev.bangent.app.data.HostDto
import dev.bangent.app.data.ModelStateDto
import dev.bangent.app.data.StatsDto
import dev.bangent.app.data.SnapshotDto
import dev.bangent.app.data.ToolOutput
import dev.bangent.app.data.TraceRange
import dev.bangent.app.data.TrustDto
import dev.bangent.app.data.ViewDto
import dev.bangent.app.data.backfillHistory
import dev.bangent.app.data.obj
import dev.bangent.app.data.string
import dev.bangent.app.data.toolOutput
import dev.bangent.app.data.with
import dev.bangent.app.data.cursorStart
import dev.bangent.app.R
import dev.bangent.app.data.BuiltinCommand
import dev.bangent.app.data.ComposerModel
import dev.bangent.app.data.ForkPointDto
import dev.bangent.app.data.MAX_ATTACHMENT_BYTES
import dev.bangent.app.data.PickedFile
import dev.bangent.app.data.ProjectDto
import dev.bangent.app.data.formatMegabytes
import dev.bangent.app.data.uploadAttachment
import dev.bangent.app.data.uploads
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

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
    val traceEpoch: String? = null,
    val cwd: String = "",
    val shared: Boolean = false,
    val attachments: List<PickedFile> = emptyList(),
    val sending: Boolean = false,
    /** Earlier prompts to fork from, while the user picks one. */
    val forkPoints: List<ForkPointDto>? = null,
    /** A session this chat just made (fork, clone, new) for the screen to open. */
    val opened: String? = null,
    val mentionFiles: List<String> = emptyList(),
    val projects: List<ProjectDto> = emptyList(),
    /** Which mentioned paths exist in the project, as far as the server has said. */
    val files: Map<String, Boolean> = emptyMap(),
) {
    val hasMessages: Boolean get() = view.messages.isNotEmpty() || historyBefore != null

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
    fun onDraftChange(text: String)
    /** `followUp` waits for the run to finish instead of steering it. */
    fun send(behavior: String? = null)
    fun attach(files: List<PickedFile>)
    fun removeAttachment(index: Int)
    fun runCommand(command: BuiltinCommand)
    /** null dismisses the fork question. */
    fun chooseFork(entryId: String?)
    fun setShared(shared: Boolean)
    fun loadProjects()
    fun moveTo(project: String)
    /** null stops looking for files to mention. */
    fun searchMentions(query: String?)
    fun askFile(path: String)
    fun consumeOpened()
    fun sharedPage(): String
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
    suspend fun loadTrace(epoch: String, range: TraceRange): Map<Long, List<JsonObject>>?
    suspend fun loadToolResult(callId: String): ToolOutput?
}

class ChatViewModel(
    private val container: AppContainer,
    private val api: ApiClient,
    private val sessionId: String,
) : ViewModel(), ChatActions {
    private val _state = MutableStateFlow(ChatUiState())
    val state: StateFlow<ChatUiState> = _state.asStateFlow()

    private var syncJob: Job? = null
    private var mentionJob: Job? = null
    private val draftSaver = DraftSaver(
        scope = viewModelScope,
        save = { draft -> api.saveDraft(sessionId, draft) },
    )
    private val fileChecks = FileCheckQueue(
        scope = viewModelScope,
        check = { batch -> api.checkFiles(sessionId, batch).files.toSet() },
        onResolved = { resolved -> _state.update { st -> st.copy(files = st.files + resolved) } },
    )

    init {
        refresh()
    }

    fun refresh() {
        syncJob?.cancel()
        syncJob = viewModelScope.launch {
            val snapshot = loadSnapshot() ?: return@launch
            val cursor = snapshot.cursor ?: return@launch
            fun startHistory(before: String?): Job? = before?.let { launch { loadHistory(it) } }

            var historyJob = startHistory(snapshot.history.before)
            try {
                followSessionEvents(
                    initialCursor = cursor,
                    events = { current -> api.sessionEvents(sessionId, current) },
                    onRecord = { record ->
                        val wasRunning = _state.value.view.running
                        val replacedMessages = record.string("type") == "bangent_messages"
                        if (replacedMessages) historyJob?.cancel()
                        _state.update { st ->
                            st.copy(
                                view = ChatReducer.fold(st.view, record).view,
                                historyBefore = if (replacedMessages) null else st.historyBefore,
                                traceEpoch = if (replacedMessages) null else st.traceEpoch,
                            )
                        }
                        if (wasRunning && !_state.value.view.running) recheckFiles()
                    },
                    onReset = {
                        historyJob?.cancelAndJoin()
                        val next = loadSnapshot()
                        when {
                            next?.cursor != null -> {
                                historyJob = startHistory(next.history.before)
                                ResetResult.Continue(next.cursor)
                            }
                            next != null || _state.value.deleted -> ResetResult.Stop
                            else -> ResetResult.Retry
                        }
                    },
                    onMoved = { target ->
                        if (target != null && target != sessionId) _state.update { it.copy(opened = target) }
                    },
                    onUnauthorized = { _state.update { it.copy(error = "Your session expired. Sign in again.") } },
                    onMissing = { _state.update { it.copy(error = "This chat no longer exists.", deleted = true) } },
                )
            } finally {
                historyJob?.cancel()
            }
        }
    }

    private suspend fun loadSnapshot(): SnapshotDto? {
        _state.update { it.copy(loading = true) }
        val draftToken = draftSaver.snapshotToken()
        return try {
            val snapshot = api.snapshot(sessionId)
            val adoptDraft = draftSaver.applyServerSnapshot(draftToken, snapshot.draft, _state.value.draft)
            _state.update {
                it.copy(
                    loading = false,
                    view = snapshot.view,
                    title = snapshot.session.title,
                    project = snapshot.session.project,
                    cwd = snapshot.session.cwd.orEmpty(),
                    shared = snapshot.session.shared,
                    draft = if (adoptDraft) snapshot.draft else it.draft,
                    trust = snapshot.trust,
                    historyBefore = snapshot.history.before,
                    traceEpoch = snapshot.traceEpoch,
                    error = null,
                )
            }
            snapshot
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
            null
        }
    }

    private suspend fun loadHistory(before: String) {
        try {
            backfillHistory(before, { api.history(sessionId, it) }) { page ->
                _state.update { st ->
                    st.copy(
                        view = st.view.copy(messages = page.messages + st.view.messages),
                        historyBefore = page.before,
                    )
                }
            }
        } catch (failure: AppFailure) {
            if (failure is AppFailure.Http && failure.code == "stale-cursor") {
                refresh()
            } else {
                fail(failure.message ?: container.text(R.string.history_unavailable))
            }
        }
    }

    override fun onDraftChange(text: String) {
        _state.update { it.copy(draft = text) }
        draftSaver.onChange(text)
    }

    fun setDraft(text: String) {
        _state.update { it.copy(draft = text) }
    }

    override fun send(behavior: String?) {
        val client = api ?: return
        val current = _state.value
        val text = current.draft.trim()
        val files = current.attachments
        if ((text.isEmpty() && files.isEmpty()) || current.sending) return
        files.firstOrNull { it.size > MAX_ATTACHMENT_BYTES }?.let {
            fail(container.text(R.string.file_too_large, it.name, formatMegabytes(it.size), (MAX_ATTACHMENT_BYTES / (1024 * 1024)).toInt()))
            return
        }
        draftSaver.cancelPending()
        _state.update { it.copy(sending = true, error = null) }
        viewModelScope.launch {
            try {
                val shell = if (files.isEmpty()) ComposerModel.shellCommand(text) else null
                if (shell != null) {
                    client.bash(sessionId, shell.command, shell.excludeFromContext)
                } else {
                    val ids = files.map { file -> upload(file) }
                    client.prompt(sessionId, text, java.util.UUID.randomUUID().toString(), ids, behavior)
                }
                _state.update { it.copy(draft = "", attachments = emptyList(), sending = false) }
                draftSaver.flushNow("")
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                _state.update { it.copy(sending = false) }
                if (failure is AppFailure.Http && failure.code == "trust-required") refresh()
                fail(failure.message ?: "Could not send that message.")
            }
        }
    }

    private suspend fun upload(file: PickedFile): String {
        val client = api ?: throw AppFailure.Unauthorized
        return try {
            uploadAttachment(client.uploads(sessionId), file).id
        } catch (failure: AppFailure.Http) {
            val detail = if (failure.status == 413) {
                container.text(R.string.file_too_large, file.name, formatMegabytes(file.size), (MAX_ATTACHMENT_BYTES / (1024 * 1024)).toInt())
            } else {
                container.text(R.string.upload_failed, file.name, failure.message ?: failure.code)
            }
            throw AppFailure.Network(detail)
        } catch (failure: java.io.IOException) {
            throw AppFailure.Network(container.text(R.string.file_unreadable, file.name))
        }
    }

    override fun attach(files: List<PickedFile>) {
        if (files.isEmpty()) return
        val next = _state.value.attachments + files
        if (next.size > MAX_ATTACHMENTS) {
            fail(container.plural(R.plurals.too_many_files, MAX_ATTACHMENTS))
            return
        }
        next.firstOrNull { it.size > MAX_ATTACHMENT_BYTES }?.let {
            fail(container.text(R.string.file_too_large, it.name, formatMegabytes(it.size), (MAX_ATTACHMENT_BYTES / (1024 * 1024)).toInt()))
        }
        _state.update { it.copy(attachments = next.filter { file -> file.size <= MAX_ATTACHMENT_BYTES }) }
    }

    override fun removeAttachment(index: Int) =
        _state.update { it.copy(attachments = it.attachments.filterIndexed { at, _ -> at != index }) }

    override fun runCommand(command: BuiltinCommand) {
        val client = api ?: return
        when (command) {
            BuiltinCommand.Model, BuiltinCommand.Thinking -> loadChoices()
            BuiltinCommand.Compact -> compact()
            BuiltinCommand.Clone -> open { client.clone(sessionId).session.id }
            BuiltinCommand.New -> open {
                val project = _state.value.project.takeIf { it.isNotEmpty() && it != "." }
                client.createSession(project).session.id
            }
            BuiltinCommand.Fork -> viewModelScope.launch {
                try {
                    val points = client.forkPoints(sessionId).messages
                    if (points.isEmpty()) fail(container.text(R.string.no_earlier_prompt))
                    else _state.update { it.copy(forkPoints = points) }
                } catch (failure: Throwable) {
                    if (failure is CancellationException) throw failure
                    fail(failure.message ?: "Could not list earlier prompts.")
                }
            }
        }
    }

    override fun chooseFork(entryId: String?) {
        _state.update { it.copy(forkPoints = null) }
        val client = api ?: return
        if (entryId != null) open { client.fork(sessionId, entryId).session.id }
    }

    private fun open(make: suspend () -> String) {
        viewModelScope.launch {
            try {
                val id = make()
                _state.update { it.copy(opened = id) }
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                fail(failure.message ?: "Could not open that chat.")
            }
        }
    }

    override fun consumeOpened() = _state.update { it.copy(opened = null) }

    override fun setShared(shared: Boolean) {
        val client = api ?: return
        viewModelScope.launch {
            try {
                val session = client.shareSession(sessionId, shared).session
                _state.update { it.copy(shared = session.shared) }
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                fail(failure.message ?: "Could not change sharing.")
            }
        }
    }

    override fun sharedPage(): String = api?.sharedPage(sessionId).orEmpty()

    override fun loadProjects() {
        val client = api ?: return
        viewModelScope.launch {
            runCatching { client.projects().projects }
                .onSuccess { projects -> _state.update { it.copy(projects = projects) } }
                .onFailure { if (it !is CancellationException) fail(it.message ?: "Could not load projects.") }
        }
    }

    override fun moveTo(project: String) {
        val client = api ?: return
        viewModelScope.launch {
            try {
                client.moveSession(sessionId, project)
                fileChecks.clear()
                _state.update { it.copy(choices = null, files = emptyMap(), mentionFiles = emptyList()) }
                refresh()
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                fail(failure.message ?: "Could not move this chat.")
            }
        }
    }

    override fun searchMentions(query: String?) {
        mentionJob?.cancel()
        val client = api ?: return
        if (query == null) return
        mentionJob = viewModelScope.launch {
            delay(150)
            val files = runCatching { client.searchFiles(sessionId, query).files }.getOrElse {
                if (it is CancellationException) throw it
                emptyList()
            }
            _state.update { it.copy(mentionFiles = files.take(ComposerModel.MAX_MENTION_FILES)) }
        }
    }

    override fun askFile(path: String) = fileChecks.enqueue(path, _state.value.files)

    /** Asks about every path not known to exist again: a run may have written it since. */
    private fun recheckFiles() = fileChecks.recheck(_state.value.files.filterValues { !it }.keys)

    private fun fail(message: String) = _state.update { it.copy(error = message) }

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

    override suspend fun loadTrace(epoch: String, range: TraceRange): Map<Long, List<JsonObject>>? {
        if (epoch != _state.value.traceEpoch) return null
        val details = mutableMapOf<Long, List<JsonObject>>()
        var next = range.from
        try {
            while (next < range.end) {
                val page = api.trace(sessionId, epoch, next, range.end)
                page.assistants.forEach { details[it.index] = it.content }
                val after = page.next ?: break
                if (after <= next || after >= range.end) return null
                next = after
            }
        } catch (failure: AppFailure) {
            if (failure is AppFailure.Http && failure.code == "stale-cursor" && epoch == _state.value.traceEpoch) refresh()
            return null
        }
        return details.takeIf { epoch == _state.value.traceEpoch }
    }

    override suspend fun loadToolResult(callId: String): ToolOutput? = try {
        toolOutput(api.toolResult(sessionId, callId))
    } catch (failure: CancellationException) {
        throw failure
    } catch (_: Throwable) {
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
        syncJob?.cancel()
        fileChecks.clear()
        draftSaver.flushOnClose(container.appScope, _state.value.draft)
    }

    class Factory(private val container: AppContainer, private val api: ApiClient, private val sessionId: String) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T = ChatViewModel(container, api, sessionId) as T
    }
}

private const val MAX_ATTACHMENTS = 20
