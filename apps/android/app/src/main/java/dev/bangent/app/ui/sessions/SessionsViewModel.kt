package dev.bangent.app.ui.sessions

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import dev.bangent.app.AppContainer
import dev.bangent.app.R
import dev.bangent.app.data.AlwaysActive
import dev.bangent.app.data.ApiClient
import dev.bangent.app.data.AppFailure
import dev.bangent.app.data.AppPreferences
import dev.bangent.app.data.ProjectDto
import dev.bangent.app.data.ReconnectBackoff
import dev.bangent.app.data.SessionListEvent
import dev.bangent.app.data.SessionSummaryDto
import dev.bangent.app.data.SseEvent
import dev.bangent.app.data.awaitActive
import dev.bangent.app.data.runWhileActive
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong

data class SessionsUiState(
    val loading: Boolean = true,
    val refreshing: Boolean = false,
    val sessions: List<SessionSummaryDto> = emptyList(),
    val projects: List<ProjectDto> = emptyList(),
    val project: String? = null,
    val query: String = "",
    val showArchived: Boolean = false,
    val archivedCount: Int = 0,
    val archivedLoading: Boolean = false,
    val archivingIds: Set<String> = emptySet(),
    val creating: Boolean = false,
    val loadingMore: Boolean = false,
    val nextCursor: String? = null,
    val error: String? = null,
    val reconnecting: Boolean = false,
    /** The chat just deleted, while Undo can bring it back. */
    val deletedId: String? = null,
) {
    /**
     * Search ignores the selected project scope and spans every project (DESIGN.md).
     */
    val visible: List<SessionSummaryDto>
        get() = filteredSessions(includeArchived = showArchived)

    /** Active (non-archived) sessions in the current scope/query, newest first. */
    val activeVisible: List<SessionSummaryDto>
        get() = filteredSessions(includeArchived = false)

    /** Archived sessions in the current scope/query, newest first. */
    val archivedVisible: List<SessionSummaryDto>
        get() {
            val trimmed = query.trim()
            val searching = trimmed.isNotEmpty()
            return sessions
                .filter { it.archived }
                .filter { searching || project == null || it.project == project }
                .filter { matchesQuery(it, trimmed, searching) }
                .sortedByDescending { it.updatedAt }
        }

    /** Real-time archived session count (never below currently loaded archived rows). */
    val effectiveArchivedCount: Int
        get() = maxOf(archivedCount, sessions.count { it.archived })

    private fun filteredSessions(includeArchived: Boolean): List<SessionSummaryDto> {
        val trimmed = query.trim()
        val searching = trimmed.isNotEmpty()
        return sessions
            .filter { searching || project == null || it.project == project }
            .filter { includeArchived || !it.archived }
            .filter { matchesQuery(it, trimmed, searching) }
            .sortedByDescending { it.updatedAt }
    }

    private fun matchesQuery(session: SessionSummaryDto, trimmed: String, searching: Boolean): Boolean =
        !searching ||
            session.title.contains(trimmed, ignoreCase = true) ||
            session.project.contains(trimmed, ignoreCase = true) ||
            projects.firstOrNull { p -> p.id == session.project }?.name?.contains(trimmed, ignoreCase = true) == true
}

/**
 * Follows the session-list SSE stream with exponential backoff + jitter and foreground/background
 * throttling: pauses immediately when [active] becomes false, and resets backoff + triggers
 * [onResume] as soon as the app returns to foreground.
 */
internal suspend fun followSessionListEvents(
    backoff: ReconnectBackoff = ReconnectBackoff(),
    active: StateFlow<Boolean> = AlwaysActive,
    onReconnecting: (Boolean) -> Unit = {},
    onResume: () -> Unit = {},
    events: () -> Flow<SseEvent>,
    onEvent: (SessionListEvent) -> Unit,
) {
    try {
        while (currentCoroutineContext().isActive) {
            if (!active.value) {
                onReconnecting(false)
                awaitActive(active)
                backoff.reset()
                onResume()
            }
            var backedOff = false
            var paused = false
            try {
                paused = !runWhileActive(active) {
                    events().collect { event ->
                        backoff.reset()
                        onReconnecting(false)
                        if (event.data.isBlank()) return@collect
                        val parsed = runCatching {
                            AppPreferences.json.decodeFromString<SessionListEvent>(event.data)
                        }.getOrNull() ?: return@collect
                        onEvent(parsed)
                    }
                }
            } catch (failure: CancellationException) {
                throw failure
            } catch (failure: AppFailure) {
                if (failure is AppFailure.Unauthorized) return
                backedOff = true
                if (!active.value) continue
                onReconnecting(true)
                runWhileActive(active) { delay(backoff.nextDelayMs()) }
            }
            if (paused) continue
            if (!backedOff) {
                if (!active.value) continue
                onReconnecting(true)
                runWhileActive(active) { delay(backoff.nextDelayMs()) }
            }
        }
    } finally {
        onReconnecting(false)
    }
}

/** What the chat list can ask for; the screen itself holds no list state. */
interface SessionsActions {
    fun refresh()
    fun loadMore()
    fun setProject(project: String?)
    fun setQuery(query: String)
    fun setShowArchived(show: Boolean)
    fun createSession(onCreated: (String) -> Unit)
    fun createProject(name: String)
    fun deleteProject(id: String)
    fun rename(id: String, title: String)
    fun archive(id: String, archived: Boolean)
    fun delete(id: String)
    fun restoreDeleted() {}
    fun dismissError()
}

class SessionsViewModel internal constructor(
    private val api: ApiClient,
    private val foreground: StateFlow<Boolean> = AlwaysActive,
    private val text: (Int) -> String = { "" },
    private val backoffFactory: () -> ReconnectBackoff = { ReconnectBackoff() },
    private val deleteUndoMs: Long = DELETE_UNDO_MS,
) : ViewModel(), SessionsActions {
    constructor(container: AppContainer, api: ApiClient) : this(
        api = api,
        foreground = container.foreground,
        text = { id -> container.text(id) },
    )

    private val _state = MutableStateFlow(SessionsUiState())
    val state: StateFlow<SessionsUiState> = _state.asStateFlow()

    private var listenJob: Job? = null
    private var pageJob: Job? = null
    private var moreJob: Job? = null
    private var archivedJob: Job? = null
    private var queryJob: Job? = null
    private val optimisticArchive = ConcurrentHashMap<String, Boolean>()
    private val inFlightArchive = ConcurrentHashMap<String, Boolean>()
    private val knownArchivedIds = ConcurrentHashMap.newKeySet<String>()
    private val archiveJobs = ConcurrentHashMap<String, Job>()
    private val archiveGenerations = ConcurrentHashMap<String, Long>()
    private val archiveSeq = AtomicLong(0L)

    init {
        loadFirstPage(api)
        listen(api)
        viewModelScope.launch { loadProjects() }
    }

    fun ackResult(sessionId: String, resultId: String) {
        if (!foreground.value) return
        viewModelScope.launch {
            try {
                api.ackResult(sessionId, resultId)
            } catch (_: AppFailure) {
                // Leave it unread; the next visit can retry the same id.
                return@launch
            }
            _state.update { state ->
                state.copy(sessions = state.sessions.map { row ->
                    if (row.id == sessionId && row.result?.id == resultId) row.copy(result = null) else row
                })
            }
        }
    }

    override fun refresh() {
        _state.update { state ->
            state.copy(
                loading = true,
                refreshing = !state.loading || state.sessions.isNotEmpty(),
            )
        }
        loadFirstPage(api)
        listen(api)
    }

    private fun mergeWithInFlight(
        serverSessions: List<SessionSummaryDto>,
        serverArchivedCount: Int,
        currentState: SessionsUiState,
        includedArchivedPage: Boolean,
    ): Pair<List<SessionSummaryDto>, Int> {
        val inFlightIds = currentState.archivingIds
        if (inFlightIds.isEmpty()) {
            return serverSessions to serverArchivedCount
        }
        val serverById = serverSessions.associateBy { it.id }
        val localById = currentState.sessions.associateBy { it.id }
        val adjusted = serverSessions.toMutableList()
        var countDelta = 0

        for (id in inFlightIds) {
            val targetArchived = inFlightArchive[id] ?: continue
            val serverRow = serverById[id]
            val localRow = localById[id]
            if (serverRow != null) {
                if (serverRow.archived != targetArchived) {
                    val idx = adjusted.indexOfFirst { it.id == id }
                    if (idx >= 0) {
                        adjusted[idx] = serverRow.copy(archived = targetArchived)
                    }
                    countDelta += if (targetArchived) 1 else -1
                }
            } else if (!targetArchived) {
                if (localRow != null) {
                    adjusted += localRow.copy(archived = false)
                }
                if (!includedArchivedPage) {
                    countDelta -= 1
                }
            } else if (localRow != null) {
                adjusted += localRow.copy(archived = true)
            }
        }

        val nextSessions = adjusted.distinctBy { it.id }.sortedByDescending { it.updatedAt }
        val nextCount = (serverArchivedCount + countDelta).coerceAtLeast(0)
        return nextSessions to nextCount
    }

    private fun cancelPageLoads() {
        pageJob?.cancel()
        moreJob?.cancel()
        archivedJob?.cancel()
        archivedJob = null
    }

    private fun loadFirstPage(client: ApiClient) {
        cancelPageLoads()
        pageJob = viewModelScope.launch {
            try {
                val query = _state.value.query
                val page = client.sessions(query = query, limit = PageSize)
                // An explicit expansion since this refresh owns the archive, even after its job finishes.
                fun needsArchive() = _state.value.showArchived && archivedJob == null
                val archivedPage = if (needsArchive()) {
                    client.sessions(archived = true, query = query, limit = PageSize).takeIf { needsArchive() }
                } else {
                    null
                }
                val merged = (page.sessions + archivedPage?.sessions.orEmpty()).distinctBy { it.id }
                val baseArchivedCount = archivedPage?.let { maxOf(it.archivedCount, merged.count { row -> row.archived }) }
                    ?: page.archivedCount
                _state.update { state ->
                    val (nextSessions, nextArchivedCount) = mergeWithInFlight(
                        serverSessions = merged,
                        serverArchivedCount = baseArchivedCount,
                        currentState = state,
                        includedArchivedPage = archivedPage != null,
                    )
                    val separateArchive = state.showArchived && archivedJob != null
                    val keepArchive = separateArchive && !state.archivedLoading
                    val rows = if (keepArchive) {
                        (state.sessions.filter { it.archived } + nextSessions).distinctBy { it.id }
                    } else nextSessions
                    rows.forEach { session ->
                        if (session.id !in state.archivingIds) {
                            if (session.archived) knownArchivedIds.add(session.id) else knownArchivedIds.remove(session.id)
                        }
                    }
                    optimisticArchive.keys.retainAll(state.archivingIds)
                    state.copy(
                        sessions = rows,
                        nextCursor = page.nextCursor,
                        archivedCount = if (keepArchive) state.archivedCount else nextArchivedCount,
                        loading = false,
                        refreshing = false,
                        archivedLoading = separateArchive && state.archivedLoading,
                        loadingMore = moreJob?.isActive == true && page.nextCursor != null,
                        error = if (keepArchive) state.error else null,
                    )
                }
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                _state.update {
                    it.copy(
                        loading = false,
                        refreshing = false,
                        archivedLoading = archivedJob != null && it.archivedLoading,
                        loadingMore = false,
                        error = errorMessage(failure, R.string.error_load_chats),
                    )
                }
            }
        }
    }

    private fun loadArchivedPage(client: ApiClient) {
        archivedJob?.cancel()
        archivedJob = viewModelScope.launch {
            try {
                val current = _state.value
                val archivedPage = client.sessions(archived = true, query = current.query, limit = PageSize)
                val archived = archivedPage.sessions.filter { it.archived }.distinctBy { it.id }
                _state.update { state ->
                    val preserved = state.sessions.filter { !it.archived || it.id in state.archivingIds }
                    val incomingArchived = archived.filterNot { it.id in state.archivingIds }
                    incomingArchived.forEach { knownArchivedIds.add(it.id) }
                    val merged = (preserved + incomingArchived).distinctBy { it.id }.sortedByDescending { it.updatedAt }
                    val baseArchivedCount = maxOf(archivedPage.archivedCount, archived.size)
                    val inFlightDelta = state.archivingIds.sumOf { id ->
                        val target = inFlightArchive[id] ?: return@sumOf 0
                        val inServerArchived = archived.any { it.id == id }
                        when {
                            !target && inServerArchived -> -1
                            target && !inServerArchived -> 1
                            else -> 0
                        }
                    }
                    state.copy(
                        sessions = merged,
                        archivedCount = (baseArchivedCount + inFlightDelta).coerceAtLeast(0),
                        archivedLoading = false,
                        error = null,
                    )
                }
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                _state.update {
                    it.copy(
                        archivedLoading = false,
                        error = errorMessage(failure, R.string.error_load_chats),
                    )
                }
            }
        }
    }

    private fun listen(client: ApiClient) {
        listenJob?.cancel()
        val backoff = backoffFactory()
        listenJob = viewModelScope.launch {
            followSessionListEvents(
                backoff = backoff,
                active = foreground,
                onReconnecting = { reconnecting ->
                    _state.update { if (it.reconnecting == reconnecting) it else it.copy(reconnecting = reconnecting) }
                },
                onResume = {
                    loadFirstPage(client)
                    if (_state.value.projects.isEmpty()) viewModelScope.launch { loadProjects() }
                },
                events = {
                    client.sessionListEvents(onOpen = {
                        backoff.reset()
                        _state.update { if (it.reconnecting) it.copy(reconnecting = false) else it }
                    })
                },
                onEvent = ::apply,
            )
        }
    }

    private fun apply(event: SessionListEvent) {
        when (event.type) {
            "ready" -> loadFirstPage(api)
            "snapshot" -> event.sessions?.let { list ->
                _state.update { state ->
                    val baseSessions = list.sortedByDescending { s -> s.updatedAt }
                    val baseCount = maxOf(state.archivedCount, list.count { it.archived })
                    val (nextSessions, nextCount) = mergeWithInFlight(
                        serverSessions = baseSessions,
                        serverArchivedCount = baseCount,
                        currentState = state,
                        includedArchivedPage = true,
                    )
                    baseSessions.forEach { session ->
                        if (session.id !in state.archivingIds) {
                            if (session.archived) knownArchivedIds.add(session.id) else knownArchivedIds.remove(session.id)
                        }
                    }
                    state.copy(
                        sessions = nextSessions,
                        archivedCount = nextCount,
                        loading = false,
                        refreshing = false,
                    )
                }
            }
            "upsert" -> _state.update { state ->
                val incoming = event.session ?: return@update state
                val inFlightTarget = if (incoming.id in state.archivingIds) inFlightArchive[incoming.id] else null
                val session = if (inFlightTarget != null && incoming.archived != inFlightTarget) {
                    incoming.copy(archived = inFlightTarget)
                } else {
                    incoming
                }
                val prev = state.sessions.firstOrNull { it.id == session.id }
                val nextSessions = if (!state.showArchived && session.archived && prev == null) {
                    state.sessions
                } else {
                    (state.sessions.filterNot { it.id == session.id } + session).sortedByDescending { it.updatedAt }
                }
                val expected = optimisticArchive[session.id]
                val wasKnownArchived = session.id in knownArchivedIds
                val nextArchivedCount = when {
                    inFlightTarget != null && incoming.archived != inFlightTarget -> state.archivedCount
                    expected == session.archived -> {
                        optimisticArchive.remove(session.id)
                        state.archivedCount
                    }
                    prev != null && prev.archived != session.archived -> {
                        if (session.archived) state.effectiveArchivedCount + 1
                        else (state.effectiveArchivedCount - 1).coerceAtLeast(0)
                    }
                    prev == null && session.archived && !wasKnownArchived -> state.effectiveArchivedCount + 1
                    prev == null && !session.archived && wasKnownArchived -> (state.effectiveArchivedCount - 1).coerceAtLeast(0)
                    else -> state.archivedCount
                }
                if (session.archived) knownArchivedIds.add(session.id) else knownArchivedIds.remove(session.id)
                state.copy(sessions = nextSessions, archivedCount = nextArchivedCount, loading = false, refreshing = false)
            }

            "remove" -> _state.update { state ->
                val removedId = event.id ?: return@update state
                api.firstPromptDrafts.forget(removedId)
                val removed = state.sessions.firstOrNull { it.id == removedId }
                val wasArchived = removed?.archived == true || removedId in knownArchivedIds
                optimisticArchive.remove(removedId)
                inFlightArchive.remove(removedId)
                knownArchivedIds.remove(removedId)
                archiveGenerations.remove(removedId)
                archiveJobs.remove(removedId)?.cancel()
                val nextSessions = state.sessions.filterNot { it.id == removedId }
                val nextArchivedCount = if (wasArchived) {
                    (state.archivedCount - 1).coerceAtLeast(0)
                } else {
                    state.archivedCount
                }
                state.copy(
                    sessions = nextSessions,
                    archivedCount = nextArchivedCount,
                    archivingIds = state.archivingIds - removedId,
                    showArchived = if (nextArchivedCount == 0 && nextSessions.none { it.archived }) false else state.showArchived,
                )
            }
        }
    }

    /** Keeps list rows and archived count immediately synced when a chat screen archives or restores a session. */
    fun applySessionArchiveUpdate(updated: SessionSummaryDto) {
        _state.update { state ->
            val existing = state.sessions.firstOrNull { it.id == updated.id }
            val nextSessions = if (!state.showArchived && updated.archived && existing == null) {
                state.sessions
            } else {
                (state.sessions.filterNot { it.id == updated.id } + updated).sortedByDescending { it.updatedAt }
            }
            val wasArchived = existing?.archived ?: (updated.id in knownArchivedIds)
            val nextArchivedCount = when {
                existing != null && existing.archived == updated.archived -> state.archivedCount
                existing == null && wasArchived == updated.archived -> state.archivedCount
                updated.archived -> state.effectiveArchivedCount + 1
                else -> (state.effectiveArchivedCount - 1).coerceAtLeast(0)
            }
            if (existing == null || existing.archived != updated.archived) {
                optimisticArchive[updated.id] = updated.archived
            }
            if (updated.archived) knownArchivedIds.add(updated.id) else knownArchivedIds.remove(updated.id)
            val nextShowArchived = if (!updated.archived && nextArchivedCount == 0 && nextSessions.none { it.archived }) {
                false
            } else {
                state.showArchived
            }
            state.copy(
                sessions = nextSessions,
                archivedCount = nextArchivedCount,
                showArchived = nextShowArchived,
            )
        }
    }

    override fun loadMore() {
        if (_state.value.nextCursor == null || moreJob?.isActive == true) return
        _state.update { it.copy(loadingMore = true) }
        moreJob = viewModelScope.launch {
            pageJob?.join()
            val current = _state.value
            val cursor = current.nextCursor ?: return@launch
            if (!current.loadingMore) return@launch
            try {
                val page = api.sessions(before = cursor, query = current.query, limit = PageSize)
                _state.update { state ->
                    state.copy(
                        sessions = (state.sessions + page.sessions).distinctBy { it.id },
                        nextCursor = page.nextCursor,
                        loadingMore = false,
                    )
                }
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                _state.update { it.copy(loadingMore = false, error = errorMessage(failure, R.string.error_load_more_chats)) }
            }
        }
    }

    private suspend fun loadProjects() {
        runCatching { api.projects().projects }
            .onSuccess { projects -> _state.update { it.copy(projects = projects) } }
    }

    override fun setProject(project: String?) = _state.update { it.copy(project = project) }

    override fun setQuery(query: String) {
        cancelPageLoads()
        _state.update { it.copy(query = query, nextCursor = null, loadingMore = false) }
        queryJob?.cancel()
        queryJob = viewModelScope.launch {
            delay(350)
            loadFirstPage(api)
        }
    }

    override fun setShowArchived(show: Boolean) {
        if (!show) {
            archivedJob?.cancel()
            _state.update { it.copy(showArchived = false, archivedLoading = false) }
            return
        }
        _state.update { it.copy(showArchived = true, archivedLoading = true) }
        loadArchivedPage(api)
    }

    override fun createSession(onCreated: (String) -> Unit) {
        if (_state.value.creating) return
        _state.update { it.copy(creating = true) }
        viewModelScope.launch {
            try {
                val session = api.createSession(_state.value.project).session
                _state.update { it.copy(creating = false) }
                onCreated(session.id)
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                _state.update { it.copy(creating = false, error = errorMessage(failure, R.string.error_start_chat)) }
            }
        }
    }

    override fun createProject(name: String) {
        val trimmed = name.trim()
        if (trimmed.isEmpty()) return
        viewModelScope.launch {
            try {
                val project = api.createProject(trimmed).project
                _state.update { it.copy(projects = it.projects + project, project = project.id) }
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                _state.update { it.copy(error = errorMessage(failure, R.string.error_create_project)) }
            }
        }
    }

    override fun deleteProject(id: String) {
        viewModelScope.launch {
            try {
                api.deleteProject(id)
                _state.update { state ->
                    state.copy(
                        projects = state.projects.filterNot { it.id == id },
                        project = state.project.takeIf { it != id },
                        sessions = state.sessions.filterNot { it.project == id },
                        loadingMore = false,
                    )
                }
                loadFirstPage(api)
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                _state.update { it.copy(error = errorMessage(failure, R.string.error_delete_project)) }
            }
        }
    }

    override fun rename(id: String, title: String) {
        viewModelScope.launch {
            try {
                api.renameSession(id, title)
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                _state.update { state -> state.copy(error = errorMessage(failure, R.string.error_rename_chat)) }
            }
        }
    }

    override fun archive(id: String, archived: Boolean) {
        val snapshot = _state.value
        if (id in snapshot.archivingIds && inFlightArchive[id] == archived) return
        val existing = snapshot.sessions.firstOrNull { it.id == id }
        val wasArchived = existing?.archived ?: !archived
        val changed = wasArchived != archived
        val wasShowingArchived = snapshot.showArchived
        val previousJob = archiveJobs[id]
        val generation = archiveSeq.incrementAndGet()

        archiveGenerations[id] = generation
        inFlightArchive[id] = archived
        if (archived) knownArchivedIds.add(id) else knownArchivedIds.remove(id)
        if (changed) {
            optimisticArchive[id] = archived
        }
        _state.update { state ->
            val updatedSessions = if (existing != null && changed) {
                state.sessions.map { if (it.id == id) it.copy(archived = archived) else it }
            } else {
                state.sessions
            }
            val baseCount = state.effectiveArchivedCount
            val nextArchivedCount = when {
                !changed -> state.archivedCount
                archived -> baseCount + 1
                else -> (baseCount - 1).coerceAtLeast(0)
            }
            val nextShowArchived = if (!archived && nextArchivedCount == 0 && updatedSessions.none { it.archived }) {
                false
            } else {
                state.showArchived
            }
            state.copy(
                sessions = updatedSessions,
                archivedCount = nextArchivedCount,
                showArchived = nextShowArchived,
                archivingIds = state.archivingIds + id,
                error = null,
            )
        }
        val job = viewModelScope.launch {
            previousJob?.join()
            try {
                val saved = api.archiveSession(id, archived).session
                if (archiveGenerations[id] != generation) return@launch
                inFlightArchive.remove(id)
                archiveJobs.remove(id)
                if (saved.archived) knownArchivedIds.add(saved.id) else knownArchivedIds.remove(saved.id)
                _state.update { state ->
                    val nextSessions = (state.sessions.filterNot { it.id == saved.id } + saved)
                        .sortedByDescending { it.updatedAt }
                    state.copy(
                        sessions = nextSessions,
                        archivingIds = state.archivingIds - id,
                    )
                }
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                if (archiveGenerations[id] != generation) return@launch
                inFlightArchive.remove(id)
                optimisticArchive.remove(id)
                archiveJobs.remove(id)
                if (changed) {
                    val rolledBackArchived = existing?.archived ?: !archived
                    if (rolledBackArchived) knownArchivedIds.add(id) else knownArchivedIds.remove(id)
                }
                _state.update { state ->
                    val rolledBackSessions = if (existing != null && changed) {
                        val hasRow = state.sessions.any { it.id == id }
                        if (hasRow) {
                            state.sessions.map { if (it.id == id) it.copy(archived = existing.archived) else it }
                        } else {
                            (state.sessions + existing).sortedByDescending { it.updatedAt }
                        }
                    } else {
                        state.sessions
                    }
                    val rolledBackCount = if (changed) {
                        if (archived) (state.archivedCount - 1).coerceAtLeast(0) else state.archivedCount + 1
                    } else {
                        state.archivedCount
                    }
                    state.copy(
                        sessions = rolledBackSessions,
                        archivedCount = rolledBackCount,
                        showArchived = if (!archived && wasShowingArchived) true else state.showArchived,
                        archivingIds = state.archivingIds - id,
                        error = errorMessage(failure, if (archived) R.string.error_archive_chat else R.string.error_restore_chat),
                    )
                }
            }
        }
        archiveJobs[id] = job
    }

    /** The delete that Undo waits for, so a restore never reaches the server before it. */
    private var deleting: Job? = null

    /** Ends the Undo; it counts from the delete, not from when a screen showed it. */
    private var deletedExpiry: Job? = null

    /** Deletes at once and offers Undo instead of asking first; the server keeps the chat restorable (ADR 0035). */
    override fun delete(id: String) {
        val removed = _state.value.sessions.firstOrNull { it.id == id }
        archiveGenerations.remove(id)
        inFlightArchive.remove(id)
        archiveJobs.remove(id)?.cancel()
        _state.update { state ->
            val wasArchived = removed?.archived == true || id in knownArchivedIds
            optimisticArchive.remove(id)
            knownArchivedIds.remove(id)
            val nextSessions = state.sessions.filterNot { it.id == id }
            val nextArchivedCount = if (wasArchived) (state.archivedCount - 1).coerceAtLeast(0) else state.archivedCount
            state.copy(
                sessions = nextSessions,
                archivedCount = nextArchivedCount,
                archivingIds = state.archivingIds - id,
                showArchived = if (nextArchivedCount == 0 && nextSessions.none { it.archived }) false else state.showArchived,
                deletedId = id,
            )
        }
        deletedExpiry?.cancel()
        deletedExpiry = viewModelScope.launch {
            delay(deleteUndoMs)
            _state.update { state -> state.copy(deletedId = state.deletedId.takeUnless { it == id }) }
        }
        deleting = viewModelScope.launch {
            try {
                api.deleteSession(id)
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                _state.update { state ->
                    state.copy(
                        sessions = if (removed != null && state.sessions.none { it.id == id }) (state.sessions + removed).sortedByDescending { it.updatedAt } else state.sessions,
                        deletedId = state.deletedId.takeUnless { it == id },
                        error = errorMessage(failure, R.string.error_delete_chat),
                    )
                }
            }
        }
    }

    override fun restoreDeleted() {
        val id = _state.value.deletedId ?: return
        _state.update { it.copy(deletedId = null) }
        deletedExpiry?.cancel()
        val landed = deleting
        viewModelScope.launch {
            landed?.join()
            try {
                applySessionArchiveUpdate(api.restoreSession(id).session)
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                _state.update { it.copy(error = text(R.string.error_restore_chat_deleted)) }
            }
        }
    }

    override fun dismissError() = _state.update { it.copy(error = null) }

    private fun errorMessage(failure: Throwable, fallbackRes: Int): String = when {
        failure is AppFailure.Unreachable -> text(R.string.error_unreachable)
        failure is AppFailure.Unauthorized -> text(R.string.session_expired)
        failure is AppFailure.Http && failure.code == "not-found" -> text(R.string.error_not_found)
        failure is AppFailure.Http && failure.code == "csrf" -> text(R.string.error_csrf)
        failure is AppFailure.Http && failure.code == "rate-limited" -> text(R.string.error_rate_limited)
        !failure.message.isNullOrBlank() -> failure.message!!
        else -> text(fallbackRes)
    }

    class Factory(private val container: AppContainer, private val api: ApiClient) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T = SessionsViewModel(container, api) as T
    }

    private companion object {
        const val PageSize = 100
    }
}

/** How long a deleted chat offers Undo; the server keeps it restorable for 30 seconds (ADR 0035). */
internal const val DELETE_UNDO_MS = 10_000L
