package dev.bangent.app.ui.chat

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import dev.bangent.app.AppContainer
import dev.bangent.app.data.AlwaysActive
import dev.bangent.app.data.ApiClient
import dev.bangent.app.data.AppFailure
import dev.bangent.app.data.AttachmentPick
import dev.bangent.app.data.AuthState
import dev.bangent.app.data.ChatReducer
import dev.bangent.app.data.ChoicesDto
import dev.bangent.app.data.HostDto
import dev.bangent.app.data.ModelStateDto
import dev.bangent.app.data.ReconnectBackoff
import dev.bangent.app.data.SessionSummaryDto
import dev.bangent.app.data.StatsDto
import dev.bangent.app.data.SnapshotDto
import dev.bangent.app.data.ToolOutput
import dev.bangent.app.data.TraceRange
import dev.bangent.app.data.TrustDto
import dev.bangent.app.data.ViewDto
import dev.bangent.app.data.obj
import dev.bangent.app.data.string
import dev.bangent.app.data.toolOutput
import dev.bangent.app.data.with
import dev.bangent.app.data.cursorStart
import dev.bangent.app.R
import dev.bangent.app.data.BuiltinCommand
import dev.bangent.app.data.ComposerModel
import dev.bangent.app.data.DELIVERY_BACKOFF_MS
import dev.bangent.app.data.Delivery
import dev.bangent.app.data.deliver
import dev.bangent.app.data.FirstPromptDrafts
import dev.bangent.app.data.ForkPointDto
import dev.bangent.app.data.MAX_ATTACHMENTS
import dev.bangent.app.data.MAX_ATTACHMENT_BYTES
import dev.bangent.app.data.HistoryAnchor
import dev.bangent.app.data.HistoryProblem
import dev.bangent.app.data.HistoryReadException
import dev.bangent.app.data.MarkdownExportLabels
import dev.bangent.app.data.MarkdownRead
import dev.bangent.app.data.SessionHistorySearch
import dev.bangent.app.data.historyProblem
import dev.bangent.app.data.readCompleteMarkdown
import dev.bangent.app.data.readEarlierHistory
import dev.bangent.app.data.readLaterHistory
import dev.bangent.app.data.PickedFile
import dev.bangent.app.data.ProjectDto
import dev.bangent.app.data.ReadingPosition
import dev.bangent.app.data.ReadingPositions
import dev.bangent.app.data.Transcript
import dev.bangent.app.data.formatMegabytes
import dev.bangent.app.data.uploadAttachment
import dev.bangent.app.data.uploads
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

// Leave room for a retry without letting abandoned provider calls accumulate across chats.
private val attachmentPickSlots = Semaphore(2)

enum class EarlierHistory { Ready, Loading, Failed, Changed }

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
    val earlier: EarlierHistory = EarlierHistory.Ready,
    /** A restored stretch of history; shown alone until it reaches the live tail at [base], then joined to it. */
    val readingWindow: ReadingWindow? = null,
    /** The read below a window shown alone, toward the tail. */
    val later: EarlierHistory = EarlierHistory.Ready,
    val readingGeneration: Long = 0,
    val traceEpoch: String? = null,
    val cwd: String = "",
    val shared: Boolean = false,
    val archived: Boolean = false,
    val archiving: Boolean = false,
    val attachments: List<PickedFile> = emptyList(),
    val addingAttachments: Boolean = false,
    val attachmentMessages: List<String> = emptyList(),
    val sending: Boolean = false,
    /** Earlier prompts to fork from, while the user picks one. */
    val forkPoints: List<ForkPointDto>? = null,
    /** A session this chat just made (fork, clone, new) for the screen to open. */
    val opened: String? = null,
    val mentionFiles: List<String> = emptyList(),
    val projects: List<ProjectDto> = emptyList(),
    /** Which mentioned paths exist in the project, as far as the server has said. */
    val files: Map<String, Boolean> = emptyMap(),
    val loaded: Boolean = false,
    val loadError: String? = null,
    val reconnecting: Boolean = false,
    val draftSaveFailed: Boolean = false,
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
    val earlierBefore: String? get() = if (readingWindow == null) historyBefore else readingWindow.before
    val windowApart: Boolean get() = readingWindow?.let { it.end < base } == true
}

/** What the chat screen can ask for; the screen itself holds no session state. */
interface ChatActions {
    fun retry() {}
    fun loadEarlier() {}
    fun loadLater() {}
    /** Leaves a window shown alone for the live tail. */
    fun leaveWindow() {}
    fun onDraftChange(text: String)
    /** `followUp` waits for the run to finish instead of steering it. */
    fun send(behavior: String? = null)
    fun attach(files: List<PickedFile>)
    fun cancelAttachmentPick() {}
    fun dismissAttachmentMessages() {}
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

class ChatViewModel internal constructor(
    private val api: ApiClient,
    private val sessionId: String,
    private val flushScope: CoroutineScope,
    private val foreground: StateFlow<Boolean> = AlwaysActive,
    private val canFlush: () -> Boolean = { true },
    private val text: (Int, Array<out Any>) -> String = { _, _ -> "" },
    private val plural: (Int, Int) -> String = { _, _ -> "" },
    private val backoffFactory: () -> ReconnectBackoff = { ReconnectBackoff() },
    private val draftDebounceMs: Long = 700L,
    private val draftRetryInitialMs: Long = 1_500L,
    private val onSessionArchived: (SessionSummaryDto) -> Unit = {},
    /** Hands a delete to the chat list, which offers its Undo; without one the chat deletes by itself. */
    private val onDeleteSession: ((String) -> Unit)? = null,
    private val readingPositions: ReadingPositions? = null,
    private val readingScope: String? = null,
    private val deliveryBackoff: List<Long> = DELIVERY_BACKOFF_MS,
) : ViewModel(), ChatActions {
    constructor(
        container: AppContainer,
        api: ApiClient,
        sessionId: String,
        onSessionArchived: (SessionSummaryDto) -> Unit = {},
        onDeleteSession: ((String) -> Unit)? = null,
    ) : this(
        api = api,
        sessionId = sessionId,
        flushScope = container.appScope,
        foreground = container.foreground,
        canFlush = { container.isActiveAccount(api) },
        text = { id, args -> container.text(id, *args) },
        plural = { id, count -> container.plural(id, count) },
        onSessionArchived = onSessionArchived,
        onDeleteSession = onDeleteSession,
        readingPositions = container.readingPositions,
        readingScope = (container.session.auth.value as? AuthState.SignedIn)
            ?.takeIf { it.api === api && it.email.isNotBlank() }
            ?.let { ReadingPositions.scope(it.baseUrl, it.email, sessionId) },
    )

    private val _state = MutableStateFlow(ChatUiState())
    val state: StateFlow<ChatUiState> = _state.asStateFlow()

    private var syncJob: Job? = null
    private var mentionJob: Job? = null
    private var historyAnchor: HistoryAnchor? = null
    internal var historyRevision: Long = 0
        private set
    private var earlierJob: Job? = null
    private var submittedBeforeSnapshot = false
    private var newSession = false
    private var draftEdit = 0L
    private val editor = Any()
    private var savedFirstDraft: FirstPromptDrafts.Revision? = null
    private var submission: ComposerSubmission? = null
    private var attachmentJob: Job? = null
    internal val historySearch = SessionHistorySearch(api, sessionId, viewModelScope)
    private val draftSaver = DraftSaver(
        scope = viewModelScope,
        debounceMs = draftDebounceMs,
        retryInitialMs = draftRetryInitialMs,
        save = { draft ->
            val current = _state.value
            val closing = submission?.takeIf {
                current.sending && it.closeSave != null && it.edit == draftEdit && it.draft == draft
            }
            val revision = when {
                closing != null -> closing.closeSave
                current.draft == draft && current.firstTurn && current.isPlainText() && viewModelScope.isActive && canFlush() ->
                    api.firstPromptDrafts.beginSave(sessionId, draft)
                else -> {
                    api.firstPromptDrafts.forget(sessionId)
                    null
                }
            }
            api.saveDraft(sessionId, draft)
            if (closing == null) savedFirstDraft = revision
            else if (canFlush()) api.firstPromptDrafts.submitted(sessionId, revision, draft, closing.requestId)
        },
        onFailureStateChanged = { failed ->
            _state.update { if (it.draftSaveFailed == failed) it else it.copy(draftSaveFailed = failed) }
        },
    )
    private val fileChecks = FileCheckQueue(
        scope = viewModelScope,
        check = { batch -> api.checkFiles(sessionId, batch).files.toSet() },
        onResolved = { resolved -> _state.update { st -> st.copy(files = st.files + resolved) } },
    )

    init {
        refresh()
        viewModelScope.launch {
            var wasActive = foreground.value
            foreground.collect { active ->
                if (!wasActive && active) {
                    val current = _state.value
                    if (!current.loaded && current.loadError != null && !current.deleted) {
                        refresh()
                    }
                }
                wasActive = active
            }
        }
    }

    override fun retry() = refresh()

    fun refresh() {
        syncJob?.cancel()
        earlierJob?.cancel()
        val backoff = backoffFactory()
        syncJob = viewModelScope.launch {
            val snapshot = loadSnapshot() ?: return@launch
            val cursor = snapshot.cursor ?: return@launch
            followSessionEvents(
                initialCursor = cursor,
                backoff = backoff,
                active = foreground,
                onReconnecting = { reconnecting ->
                    _state.update { if (it.reconnecting == reconnecting) it else it.copy(reconnecting = reconnecting) }
                },
                events = { current ->
                    api.sessionEvents(sessionId, current, onOpen = {
                        backoff.reset()
                        _state.update { if (it.reconnecting) it.copy(reconnecting = false) else it }
                    })
                },
                onRecord = { record ->
                    val wasRunning = _state.value.view.running
                    val replacedMessages = record.string("type") == "bangent_messages"
                    if (replacedMessages) installHistoryAnchor(null, replacement = true)
                    _state.update { st ->
                        st.copy(
                            view = ChatReducer.fold(st.view, record).view,
                            historyBefore = if (replacedMessages) null else st.historyBefore,
                            traceEpoch = if (replacedMessages) null else st.traceEpoch,
                            earlier = if (replacedMessages) EarlierHistory.Ready else st.earlier,
                            readingWindow = if (replacedMessages) null else st.readingWindow,
                            later = if (replacedMessages) EarlierHistory.Ready else st.later,
                            readingGeneration = if (replacedMessages) st.readingGeneration + 1 else st.readingGeneration,
                        )
                    }
                    if (record.string("type") == "bangent_prompt_taken") reconcilePromptReceipt(record.string("requestId"))
                    if (wasRunning && !_state.value.view.running) recheckFiles()
                },
                onReset = {
                    cancelEarlier()
                    val next = loadSnapshot()
                    if (next == null) {
                        installHistoryAnchor(null, replacement = true)
                        _state.update {
                            it.copy(historyBefore = null, traceEpoch = null, earlier = EarlierHistory.Ready,
                                readingWindow = null, later = EarlierHistory.Ready, readingGeneration = it.readingGeneration + 1)
                        }
                    }
                    when {
                        next?.cursor != null -> ResetResult.Continue(next.cursor)
                        next != null || _state.value.deleted -> ResetResult.Stop
                        else -> ResetResult.Retry
                    }
                },
                onMoved = { target ->
                    if (target != null && target != sessionId) {
                        cancelAttachmentPick()
                        _state.update { it.copy(opened = target) }
                    }
                },
                onUnauthorized = {
                    cancelAttachmentPick()
                    _state.update { it.copy(error = textOf(R.string.session_expired)) }
                },
                onMissing = {
                    api.firstPromptDrafts.forget(sessionId)
                    cancelAttachmentPick()
                    _state.update { it.copy(error = textOf(R.string.error_not_found), deleted = true) }
                },
            )
        }
    }

    private suspend fun loadSnapshot(): SnapshotDto? {
        _state.update { it.copy(loading = !it.loaded, loadError = null) }
        val draftToken = draftSaver.snapshotToken()
        val savedAtStart = api.firstPromptDrafts.savedRevision(sessionId)
        return try {
            val snapshot = api.snapshot(sessionId)
            newSession = snapshot.session.id == sessionId && !snapshot.session.hasMessages && snapshot.trust == null
            installHistoryAnchor(HistoryAnchor.from(sessionId, snapshot))
            // Treat a receipted local edit as already empty, including the close-flush baseline. Never clear by PUT here.
            val restoredDraft = if (submission == null && canFlush() && draftToken >= 0 && draftToken == draftSaver.snapshotToken()) {
                api.firstPromptDrafts.restore(sessionId, snapshot, editor, savedAtStart)
            } else snapshot.draft
            val adoptDraft = submission == null && draftSaver.applyServerSnapshot(draftToken, restoredDraft, _state.value.draft)
            _state.update {
                it.copy(
                    loading = false,
                    loaded = true,
                    loadError = null,
                    view = snapshot.view,
                    title = snapshot.session.title,
                    project = snapshot.session.project,
                    cwd = snapshot.session.cwd.orEmpty(),
                    shared = snapshot.session.shared,
                    archived = if (it.archiving) it.archived else snapshot.session.archived,
                    draft = if (adoptDraft) restoredDraft else it.draft,
                    trust = snapshot.trust,
                    historyBefore = snapshot.history.before,
                    traceEpoch = snapshot.traceEpoch,
                    earlier = EarlierHistory.Ready,
                    readingWindow = null,
                    later = EarlierHistory.Ready,
                    readingGeneration = it.readingGeneration + 1,
                    error = null,
                )
            }
            if (snapshot.session.id == sessionId) snapshot.view.promptReceipts.forEach(::reconcilePromptReceipt)
            snapshot
        } catch (failure: Throwable) {
            if (failure is CancellationException) throw failure
            val missing = failure is AppFailure.Http && failure.status == 404
            if (missing) {
                api.firstPromptDrafts.forget(sessionId)
                cancelAttachmentPick()
            }
            val message = errorMessage(failure, R.string.error_open_chat)
            _state.update {
                val initialFailure = !it.loaded && !missing
                it.copy(
                    loading = false,
                    loadError = if (initialFailure) message else it.loadError,
                    error = if (initialFailure) null else message,
                    deleted = it.deleted || missing,
                    earlier = if (it.earlier == EarlierHistory.Loading) EarlierHistory.Changed else it.earlier,
                    later = if (it.later == EarlierHistory.Loading) EarlierHistory.Changed else it.later,
                )
            }
            null
        }
    }

    private fun installHistoryAnchor(next: HistoryAnchor?, replacement: Boolean = false) {
        if (next == historyAnchor && !replacement) return
        historyAnchor = next
        historyRevision++
        earlierJob?.cancel()
        historySearch.observeSnapshot(next, replacement = replacement)
    }

    internal suspend fun restoreReading(generation: Long): ReadingRestore? {
        val anchor = historyAnchor ?: return null
        val scope = readingScope ?: return null
        fun current(st: ChatUiState) = canFlush() && !st.deleted && st.opened == null &&
            st.readingGeneration == generation && historyAnchor == anchor
        val start = _state.value.takeIf(::current) ?: return null
        if (submittedBeforeSnapshot) {
            submittedBeforeSnapshot = false
            saveReading(generation, null)
            return null
        }
        val position = readingPositions?.load(scope, anchor) ?: return null
        val index = position.index ?: return null
        if (index >= start.base) {
            // A streaming block can use the next saved index; it cannot restore a bookmark.
            return ReadingRestore(position).takeIf { index < start.base + start.view.messages.size }
        }
        val existing = start.readingWindow
        if (existing != null && index in existing.base until existing.end) return ReadingRestore(position, existing)
        val before = start.historyBefore ?: return null
        val window = try {
            api.readReadingWindow(anchor, before, index)
        } catch (_: AppFailure) {
            null
        } catch (_: HistoryReadException) {
            null
        } ?: return null
        currentCoroutineContext().ensureActive()
        val st = _state.value
        if (!current(st) || st.historyBefore != before || st.readingWindow != existing) return null
        val joined = window.end >= st.base
        val view = if (joined) st.view.copy(messages = window.messages.take((st.base - window.base).toInt()) + st.view.messages) else ViewDto(messages = window.messages)
        if (Transcript.blocks(view, window.base).none { it.id == position.block }) return null
        _state.value = st.copy(readingWindow = window)
        return ReadingRestore(position, window)
    }

    internal fun saveReading(generation: Long, position: ReadingPosition?) {
        val anchor = historyAnchor ?: return
        val scope = readingScope ?: return
        val st = _state.value
        if (!canFlush() || st.deleted || st.opened != null || st.readingGeneration != generation) return
        if (position != null) {
            val index = position.index ?: return
            val window = st.readingWindow
            if (index !in st.base until st.base + st.view.messages.size &&
                (window == null || index !in window.base until window.end)) return
        }
        readingPositions?.save(scope, anchor, position)
    }

    override fun loadEarlier() {
        val before = _state.value.earlierBefore ?: return
        readHistory(::loadEarlier, { it.earlier }, { st, status -> st.copy(earlier = status) }, { it.earlierBefore == before }) { anchor ->
            val page = api.readEarlierHistory(anchor, before)
            val base = cursorStart(page.before)
            return@readHistory { st ->
                val old = st.readingWindow
                if (old != null) st.copy(readingWindow = ReadingWindow(base, page.messages + old.messages, page.before))
                else st.copy(view = st.view.copy(messages = page.messages + st.view.messages), historyBefore = page.before)
            }
        }
    }

    override fun loadLater() {
        val window = _state.value.readingWindow?.takeIf { _state.value.windowApart } ?: return
        readHistory(::loadLater, { it.later }, { st, status -> st.copy(later = status) }, { it.readingWindow === window }) { anchor ->
            val page = api.readLaterHistory(anchor, window.end)
            return@readHistory { st ->
                val grown = ReadingWindow(window.base, window.messages + page.messages, window.before)
                if (grown.end < st.base) st.copy(readingWindow = grown)
                else st.copy(
                    view = st.view.copy(messages = grown.messages.take((st.base - grown.base).toInt()) + st.view.messages),
                    historyBefore = grown.before,
                    readingWindow = null,
                )
            }
        }
    }

    override fun leaveWindow() {
        if (!_state.value.windowApart) return
        cancelEarlier()
        _state.update { it.copy(readingWindow = null, earlier = EarlierHistory.Ready, later = EarlierHistory.Ready) }
    }

    /** A read asked for while another was running; it runs, against the state then, when that one ends. */
    private var queuedRead: (() -> Unit)? = null

    /** One history read at a time, for either end of what the thread shows; a stale answer changes nothing. */
    private fun readHistory(
        again: () -> Unit,
        status: (ChatUiState) -> EarlierHistory,
        withStatus: (ChatUiState, EarlierHistory) -> ChatUiState,
        stillAsked: (ChatUiState) -> Boolean,
        read: suspend (HistoryAnchor) -> (ChatUiState) -> ChatUiState,
    ) {
        val anchor = historyAnchor ?: return
        val current = _state.value
        if (status(current) == EarlierHistory.Loading) return
        if (earlierJob?.isActive == true) {
            queuedRead = again
            return
        }
        if (status(current) == EarlierHistory.Changed) {
            _state.update { withStatus(it, EarlierHistory.Loading) }
            refresh()
            return
        }
        val revision = historyRevision
        _state.update { withStatus(it, EarlierHistory.Loading) }
        earlierJob = viewModelScope.launch {
            fun isCurrent() = canFlush() && revision == historyRevision && stillAsked(_state.value)
            try {
                val apply = read(anchor)
                currentCoroutineContext().ensureActive()
                if (isCurrent()) _state.update { withStatus(apply(it), EarlierHistory.Ready) }
            } catch (failure: AppFailure) {
                currentCoroutineContext().ensureActive()
                if (isCurrent()) _state.update {
                    val problem = failure.historyProblem()
                    withStatus(it, if (problem == HistoryProblem.Changed || problem == HistoryProblem.NotReady) EarlierHistory.Changed else EarlierHistory.Failed)
                }
            } catch (_: HistoryReadException) {
                if (isCurrent()) _state.update { withStatus(it, EarlierHistory.Failed) }
            } finally {
                if (earlierJob === coroutineContext[Job]) earlierJob = null
                val next = queuedRead
                queuedRead = null
                if (isActive) next?.invoke()
            }
        }
    }

    internal fun cancelEarlier() {
        queuedRead = null
        if (earlierJob?.isActive != true) return
        earlierJob?.cancel()
        _state.update {
            it.copy(earlier = if (it.earlier == EarlierHistory.Loading) EarlierHistory.Ready else it.earlier,
                later = if (it.later == EarlierHistory.Loading) EarlierHistory.Ready else it.later)
        }
    }

    internal suspend fun readMarkdown(labels: MarkdownExportLabels): MarkdownRead = api.readCompleteMarkdown(sessionId, labels)

    internal fun canDeliverMarkdown(revision: Long, read: MarkdownRead.Complete): Boolean =
        canFlush() && !_state.value.deleted && _state.value.opened == null && revision == historyRevision &&
            (historyAnchor == null || historyAnchor == read.anchor)

    override fun onDraftChange(text: String) {
        if (text == _state.value.draft) return
        setDraft(text)
        draftSaver.onChange(text)
    }

    fun setDraft(text: String) {
        if (text == _state.value.draft) return
        draftEdit++
        savedFirstDraft = null
        api.firstPromptDrafts.edited(sessionId, editor, text.isEmpty())
        _state.update { it.copy(draft = text) }
    }

    private val ChatUiState.firstTurn: Boolean
        get() = newSession && !running && !awaitingResponse && !hasMessages && view.promptReceipts.isEmpty()

    private fun ChatUiState.isPlainText(): Boolean {
        val text = draft.trim()
        return loaded && !deleted && attachments.isEmpty() &&
            text.isNotEmpty() && !text.startsWith('!') && !text.startsWith('/')
    }

    override fun send(behavior: String?) {
        val current = _state.value
        val text = current.draft.trim()
        val files = current.attachments
        if (current.addingAttachments || !canUseComposer(current) || current.sending || (text.isEmpty() && files.isEmpty())) return
        files.firstOrNull { it.size > MAX_ATTACHMENT_BYTES }?.let {
            fail(textOf(R.string.file_too_large, it.name, formatMegabytes(it.size), (MAX_ATTACHMENT_BYTES / (1024 * 1024)).toInt()))
            return
        }
        if (!current.loaded) submittedBeforeSnapshot = true
        leaveWindow()
        saveReading(current.readingGeneration, null)
        val shell = if (files.isEmpty()) ComposerModel.shellCommand(text) else null
        // Sending the same input again after a failure is the same submission: its id lets the agent answer it if an
        // earlier attempt was taken after all (ADR 0031).
        val previous = submission?.takeIf { it.sameInput(current) && it.behavior == behavior }
        val attempt = ComposerSubmission(
            requestId = previous?.requestId ?: java.util.UUID.randomUUID().toString(),
            draft = current.draft,
            edit = draftEdit,
            files = files,
            behavior = behavior,
            uploaded = previous?.uploaded,
        )
        submission = attempt
        val plain = behavior == null && current.isPlainText() && (previous == null || previous.edit == draftEdit)
        when {
            !plain -> api.firstPromptDrafts.forget(sessionId)
            !current.firstTurn -> api.firstPromptDrafts.sending(sessionId, editor, attempt.requestId)
            savedFirstDraft != null ->
                api.firstPromptDrafts.submitted(sessionId, savedFirstDraft, current.draft, attempt.requestId)
            previous == null && draftSaver.awaitingDebounce -> {
                // Reserve this edit before the POST. Only a successful close flush can bind its receipt.
                attempt.closeSave = api.firstPromptDrafts.beginSave(sessionId, current.draft)
            }
            else -> api.firstPromptDrafts.forget(sessionId)
        }
        draftSaver.cancelPending()
        _state.update { it.copy(sending = true, error = null) }
        viewModelScope.launch {
            val delivery = try {
                val ids = if (shell == null) attempt.uploaded ?: files.map { file -> upload(file) }.also { attempt.uploaded = it } else emptyList()
                // A receipt for this submission finishes it, so it stands for having been received.
                deliver(backoff = deliveryBackoff, received = { submission !== attempt }) {
                    if (shell != null) {
                        api.bash(sessionId, shell.command, shell.excludeFromContext, attempt.requestId)
                    } else {
                        api.prompt(sessionId, text, attempt.requestId, ids, behavior)
                    }
                }
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                Delivery.Undelivered(failure)
            }
            if (!canFlush()) return@launch
            when (delivery) {
                is Delivery.Delivered -> finishSubmission(attempt)
                is Delivery.Refused -> {
                    val failure = delivery.failure
                    if (failure is AppFailure.Http && failure.code == "attachment-not-found") attempt.uploaded = null
                    if (!keepFailed(attempt)) return@launch
                    api.firstPromptDrafts.resolved(sessionId, editor, attempt.requestId, confirmed = false)
                    if (failure is AppFailure.Http && failure.code == "trust-required") refresh()
                    failSubmission(attempt, errorMessage(failure, R.string.error_send_message))
                }
                is Delivery.Undelivered -> {
                    if (!keepFailed(attempt)) return@launch
                    failSubmission(attempt, errorMessage(delivery.failure ?: AppFailure.Unreachable, R.string.error_send_message))
                }
            }
        }
    }

    private fun failSubmission(attempt: ComposerSubmission, message: String) {
        attempt.error = message
        fail(message)
    }

    /** Leaves a submission that did not go through in the composer, to send again as it is. False once something else took over. */
    private fun keepFailed(attempt: ComposerSubmission): Boolean {
        if (submission !== attempt) return false
        _state.update { it.copy(sending = false) }
        draftSaver.onChange(_state.value.draft)
        return true
    }

    private fun reconcilePromptReceipt(id: String?) {
        val attempt = submission ?: return
        if (id != null && attempt.requestId == id) finishSubmission(attempt)
    }

    private fun finishSubmission(attempt: ComposerSubmission) {
        if (submission !== attempt || !canFlush()) return
        submission = null
        val current = _state.value
        val clearDraft = draftEdit == attempt.edit && current.draft == attempt.draft
        api.firstPromptDrafts.resolved(sessionId, editor, attempt.requestId, confirmed = clearDraft && canFlush())
        _state.update {
            it.copy(
                draft = if (clearDraft) "" else it.draft,
                attachments = it.attachments - attempt.files.toSet(),
                sending = false,
                // A receipt that arrives after the attempts ran out answers the error they left.
                error = if (attempt.error != null && it.error == attempt.error) null else it.error,
            )
        }
        if (clearDraft && canFlush()) draftSaver.onChange("", immediate = true)
    }

    private class ComposerSubmission(
        val requestId: String,
        val draft: String,
        val edit: Long,
        val files: List<PickedFile>,
        val behavior: String?,
        var uploaded: List<String>?,
    ) {
        var error: String? = null
        var closeSave: FirstPromptDrafts.Revision? = null

        fun sameInput(current: ChatUiState): Boolean = draft.trim() == current.draft.trim() && files == current.attachments
    }

    private suspend fun upload(file: PickedFile): String {
        return try {
            uploadAttachment(api.uploads(sessionId), file).id
        } catch (failure: AppFailure.Http) {
            val detail = if (failure.status == 413) {
                textOf(R.string.file_too_large, file.name, formatMegabytes(file.size), (MAX_ATTACHMENT_BYTES / (1024 * 1024)).toInt())
            } else {
                textOf(R.string.upload_failed, file.name, failure.message ?: failure.code)
            }
            throw AppFailure.Network(detail)
        } catch (failure: java.io.IOException) {
            throw AppFailure.Network(textOf(R.string.file_unreadable, file.name))
        }
    }

    private fun canUseComposer(state: ChatUiState) =
        !state.deleted && state.opened == null && canFlush() && viewModelScope.isActive

    internal fun addPickedAttachments(count: Int, read: suspend (Int) -> AttachmentPick) {
        val current = _state.value
        if (count <= 0 || current.addingAttachments || !canUseComposer(current)) return
        if (!attachmentPickSlots.tryAcquire()) {
            _state.update { it.copy(attachmentMessages = listOf(textOf(R.string.attachment_pick_busy))) }
            return
        }
        _state.update { it.copy(addingAttachments = true, attachmentMessages = emptyList()) }
        val job = viewModelScope.launch(start = CoroutineStart.LAZY) {
            val ready = mutableListOf<PickedFile>()
            val messages = mutableListOf<String>()
            var inspected = 0
            try {
                while (inspected < minOf(count, MAX_ATTACHMENTS)) {
                    val now = _state.value
                    if (!canUseComposer(now)) return@launch
                    if (now.attachments.size + ready.size >= MAX_ATTACHMENTS) break
                    when (val item = read(inspected++)) {
                        is AttachmentPick.Ready -> ready += item.file
                        is AttachmentPick.Unreadable -> messages += textOf(
                            R.string.attachment_pick_unreadable, attachmentLabel(item.index, item.name),
                        )
                        is AttachmentPick.TooLarge -> messages += textOf(
                            R.string.attachment_pick_too_large, attachmentLabel(item.index, item.name),
                            (MAX_ATTACHMENT_BYTES / (1024 * 1024)).toInt(),
                        )
                    }
                    currentCoroutineContext().ensureActive()
                }
                val now = _state.value
                if (!canUseComposer(now)) return@launch
                val added = ready.take(MAX_ATTACHMENTS - now.attachments.size)
                val skipped = count - inspected + ready.size - added.size
                if (skipped > 0) messages += textOf(R.string.attachment_pick_count, skipped, MAX_ATTACHMENTS)
                _state.value = now.copy(
                    attachments = now.attachments + added,
                    addingAttachments = false,
                    attachmentMessages = messages,
                )
            } finally {
                if (attachmentJob === coroutineContext[Job]) {
                    attachmentJob = null
                    _state.update { it.copy(addingAttachments = false) }
                }
            }
        }
        attachmentJob = job
        job.invokeOnCompletion { attachmentPickSlots.release() }
        job.start()
    }

    private fun attachmentLabel(index: Int, name: String?) = name ?: textOf(R.string.attachment_pick_item, index)

    override fun cancelAttachmentPick() {
        val job = attachmentJob ?: return
        attachmentJob = null
        _state.update { it.copy(addingAttachments = false) }
        job.cancel()
    }

    override fun dismissAttachmentMessages() = _state.update { it.copy(attachmentMessages = emptyList()) }

    override fun attach(files: List<PickedFile>) {
        if (files.isEmpty() || !canUseComposer(_state.value)) return
        val next = _state.value.attachments + files
        if (next.size > MAX_ATTACHMENTS) {
            fail(plural(R.plurals.too_many_files, MAX_ATTACHMENTS))
            return
        }
        next.firstOrNull { it.size > MAX_ATTACHMENT_BYTES }?.let {
            fail(textOf(R.string.file_too_large, it.name, formatMegabytes(it.size), (MAX_ATTACHMENT_BYTES / (1024 * 1024)).toInt()))
        }
        _state.update { it.copy(attachments = next.filter { file -> file.size <= MAX_ATTACHMENT_BYTES }) }
    }

    override fun removeAttachment(index: Int) =
        _state.update { it.copy(attachments = it.attachments.filterIndexed { at, _ -> at != index }) }

    override fun runCommand(command: BuiltinCommand) {
        when (command) {
            BuiltinCommand.Model, BuiltinCommand.Thinking -> loadChoices()
            BuiltinCommand.Compact -> compact()
            BuiltinCommand.Clone -> open { api.clone(sessionId).session.id }
            BuiltinCommand.New -> open {
                val project = _state.value.project.takeIf { it.isNotEmpty() && it != "." }
                api.createSession(project).session.id
            }
            BuiltinCommand.Fork -> viewModelScope.launch {
                try {
                    val points = api.forkPoints(sessionId).messages
                    if (points.isEmpty()) fail(textOf(R.string.no_earlier_prompt))
                    else _state.update { it.copy(forkPoints = points) }
                } catch (failure: Throwable) {
                    if (failure is CancellationException) throw failure
                    fail(errorMessage(failure, R.string.error_list_fork_points))
                }
            }
        }
    }

    override fun chooseFork(entryId: String?) {
        _state.update { it.copy(forkPoints = null) }
        if (entryId != null) open { api.fork(sessionId, entryId).session.id }
    }

    private fun open(make: suspend () -> String) {
        viewModelScope.launch {
            try {
                val id = make()
                cancelAttachmentPick()
                _state.update { it.copy(opened = id) }
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                fail(errorMessage(failure, R.string.error_open_other_chat))
            }
        }
    }

    override fun consumeOpened() = _state.update { it.copy(opened = null) }

    override fun setShared(shared: Boolean) {
        viewModelScope.launch {
            try {
                val session = api.shareSession(sessionId, shared).session
                _state.update { it.copy(shared = session.shared) }
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                fail(errorMessage(failure, R.string.error_change_sharing))
            }
        }
    }

    override fun sharedPage(): String = api.sharedPage(sessionId)

    override fun loadProjects() {
        viewModelScope.launch {
            try {
                val projects = api.projects().projects
                _state.update { it.copy(projects = projects) }
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                fail(errorMessage(failure, R.string.error_load_projects))
            }
        }
    }

    override fun moveTo(project: String) {
        viewModelScope.launch {
            try {
                api.moveSession(sessionId, project)
                fileChecks.clear()
                _state.update { it.copy(choices = null, files = emptyMap(), mentionFiles = emptyList()) }
                refresh()
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                fail(errorMessage(failure, R.string.error_move_chat))
            }
        }
    }

    override fun searchMentions(query: String?) {
        mentionJob?.cancel()
        if (query == null) return
        mentionJob = viewModelScope.launch {
            delay(150)
            val files = runCatching { api.searchFiles(sessionId, query).files }.getOrElse {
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

    private fun textOf(id: Int, vararg args: Any): String = text(id, args)

    private fun errorMessage(failure: Throwable, fallbackRes: Int): String = when {
        failure is AppFailure.Unreachable -> textOf(R.string.error_unreachable)
        failure is AppFailure.Unauthorized -> textOf(R.string.session_expired)
        failure is AppFailure.Http && failure.code == "not-found" -> textOf(R.string.error_not_found)
        failure is AppFailure.Http && failure.code == "csrf" -> textOf(R.string.error_csrf)
        failure is AppFailure.Http && failure.code == "rate-limited" -> textOf(R.string.error_rate_limited)
        !failure.message.isNullOrBlank() -> failure.message!!
        else -> textOf(fallbackRes)
    }

    override fun abort() {
        viewModelScope.launch {
            try {
                api.abort(sessionId)
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                _state.update { state -> state.copy(error = errorMessage(failure, R.string.error_stop_run)) }
            }
        }
    }

    override fun trust(choice: String) {
        viewModelScope.launch {
            try {
                api.trust(sessionId, choice)
                refresh()
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                _state.update { it.copy(error = errorMessage(failure, R.string.error_save_choice)) }
            }
        }
    }

    fun answer(dialogId: String, answer: JsonObject) {
        _state.update { st -> st.copy(view = st.view.copy(dialogs = st.view.dialogs.filter { it.string("id") != dialogId })) }
        viewModelScope.launch {
            try {
                api.answerUi(sessionId, dialogId, answer)
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                _state.update { st -> st.copy(error = errorMessage(failure, R.string.error_answer_request)) }
            }
        }
    }

    override fun answerValue(dialogId: String, value: String) = answer(dialogId, JsonObject(mapOf("value" to JsonPrimitive(value))))

    override fun answerConfirmed(dialogId: String, confirmed: Boolean) = answer(dialogId, JsonObject(mapOf("confirmed" to JsonPrimitive(confirmed))))

    override fun cancelDialog(dialogId: String) = answer(dialogId, JsonObject(mapOf("cancelled" to JsonPrimitive(true))))

    override fun loadChoices() {
        if (_state.value.choices != null) return
        viewModelScope.launch {
            try {
                val choices = api.choices(sessionId)
                _state.update { it.copy(choices = choices) }
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                _state.update { it.copy(error = errorMessage(failure, R.string.error_load_models)) }
            }
        }
    }

    override fun selectModel(provider: String, modelId: String) {
        viewModelScope.launch {
            try {
                val result = api.setModel(sessionId, provider, modelId, _state.value.thinkingLevel)
                mergeState(result)
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                _state.update { it.copy(error = errorMessage(failure, R.string.error_switch_models)) }
            }
        }
    }

    override fun selectThinking(level: String) {
        viewModelScope.launch {
            try {
                val result = api.setThinking(sessionId, level)
                mergeState(result)
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                _state.update { it.copy(error = errorMessage(failure, R.string.error_change_thinking)) }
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
        viewModelScope.launch {
            try {
                val stats = api.stats(sessionId)
                _state.update { it.copy(stats = stats) }
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                if (!quiet) _state.update { it.copy(error = errorMessage(failure, R.string.error_load_usage)) }
            }
        }
    }

    override fun rename(title: String) {
        val next = title.trim()
        if (next.isEmpty()) return
        viewModelScope.launch {
            try {
                val session = api.renameSession(sessionId, next).session
                _state.update { it.copy(title = session.title) }
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                _state.update { it.copy(error = errorMessage(failure, R.string.error_rename_chat)) }
            }
        }
    }

    override fun archive(archived: Boolean) {
        val current = _state.value
        if (current.archiving || current.archived == archived) return
        val previous = current.archived
        _state.update { it.copy(archived = archived, archiving = true, error = null) }
        flushScope.launch {
            try {
                val saved = api.archiveSession(sessionId, archived).session
                _state.update { it.copy(archived = saved.archived, archiving = false) }
                if (canFlush()) onSessionArchived(saved)
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                _state.update { st ->
                    st.copy(
                        archived = previous,
                        archiving = false,
                        error = errorMessage(failure, if (archived) R.string.error_archive_chat else R.string.error_restore_chat),
                    )
                }
            }
        }
    }

    override fun delete() {
        onDeleteSession?.let { hand ->
            cancelAttachmentPick()
            hand(sessionId)
            _state.update { it.copy(deleted = true) }
            return
        }
        viewModelScope.launch {
            try {
                api.deleteSession(sessionId)
                cancelAttachmentPick()
                _state.update { it.copy(deleted = true) }
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                _state.update { it.copy(error = errorMessage(failure, R.string.error_delete_chat)) }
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
        return details.takeIf { canFlush() && epoch == _state.value.traceEpoch }
    }

    override suspend fun loadToolResult(callId: String): ToolOutput? {
        val revision = historyRevision
        return try {
            toolOutput(api.toolResult(sessionId, callId)).takeIf { canFlush() && revision == historyRevision }
        } catch (failure: CancellationException) {
            throw failure
        } catch (_: AppFailure) {
            null
        }
    }

    override fun compact() {
        viewModelScope.launch {
            try {
                api.compact(sessionId, null)
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                _state.update { st -> st.copy(error = errorMessage(failure, R.string.error_compact_chat)) }
            }
        }
    }

    override fun onCleared() {
        super.onCleared()
        syncJob?.cancel()
        fileChecks.clear()
        draftSaver.flushOnClose(flushScope, _state.value.draft, canFlush)
    }

    class Factory(
        private val container: AppContainer,
        private val api: ApiClient,
        private val sessionId: String,
        private val onSessionArchived: (SessionSummaryDto) -> Unit = {},
        private val onDeleteSession: ((String) -> Unit)? = null,
    ) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T =
            ChatViewModel(container, api, sessionId, onSessionArchived, onDeleteSession) as T
    }
}
