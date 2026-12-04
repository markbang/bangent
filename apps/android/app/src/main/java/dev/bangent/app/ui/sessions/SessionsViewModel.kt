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

data class SessionsUiState(
    val loading: Boolean = true,
    val sessions: List<SessionSummaryDto> = emptyList(),
    val projects: List<ProjectDto> = emptyList(),
    val project: String? = null,
    val query: String = "",
    val showArchived: Boolean = false,
    val creating: Boolean = false,
    val loadingMore: Boolean = false,
    val nextCursor: String? = null,
    val error: String? = null,
    val reconnecting: Boolean = false,
) {
    /**
     * Search ignores the selected project scope and spans every project (DESIGN.md).
     */
    val visible: List<SessionSummaryDto>
        get() {
            val trimmed = query.trim()
            val searching = trimmed.isNotEmpty()
            return sessions
                .filter { searching || project == null || it.project == project }
                .filter { showArchived || !it.archived }
                .filter {
                    !searching ||
                        it.title.contains(trimmed, ignoreCase = true) ||
                        it.project.contains(trimmed, ignoreCase = true) ||
                        projects.firstOrNull { p -> p.id == it.project }?.name?.contains(trimmed, ignoreCase = true) == true
                }
                .sortedByDescending { it.updatedAt }
        }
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
    fun dismissError()
}

class SessionsViewModel internal constructor(
    private val api: ApiClient,
    private val foreground: StateFlow<Boolean> = AlwaysActive,
    private val text: (Int) -> String = { "" },
    private val backoffFactory: () -> ReconnectBackoff = { ReconnectBackoff() },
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
    private var queryJob: Job? = null

    init {
        refresh()
        viewModelScope.launch { loadProjects() }
    }

    override fun refresh() {
        _state.update { it.copy(loading = true) }
        loadFirstPage(api)
        listen(api)
    }

    private fun loadFirstPage(client: ApiClient) {
        pageJob?.cancel()
        pageJob = viewModelScope.launch {
            try {
                val current = _state.value
                val page = client.sessions(query = current.query, limit = PageSize)
                val archived = if (current.showArchived) {
                    client.sessions(archived = true, query = current.query, limit = PageSize).sessions
                } else {
                    emptyList()
                }
                val merged = (page.sessions + archived).distinctBy { it.id }
                _state.update {
                    it.copy(sessions = merged, nextCursor = page.nextCursor, loading = false, loadingMore = false, error = null)
                }
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                _state.update { it.copy(loading = false, loadingMore = false, error = errorMessage(failure, R.string.error_load_chats)) }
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
                _state.update { it.copy(sessions = list.sortedByDescending { s -> s.updatedAt }, loading = false) }
            }
            "upsert" -> _state.update { state ->
                val session = event.session ?: return@update state
                val next = state.sessions.filterNot { it.id == session.id } + session
                state.copy(sessions = next.sortedByDescending { it.updatedAt }, loading = false)
            }

            "remove" -> _state.update { state -> state.copy(sessions = state.sessions.filterNot { it.id == event.id }) }
        }
    }

    override fun loadMore() {
        val current = _state.value
        val cursor = current.nextCursor ?: return
        if (current.loadingMore) return
        _state.update { it.copy(loadingMore = true) }
        viewModelScope.launch {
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
        _state.update { it.copy(query = query) }
        queryJob?.cancel()
        queryJob = viewModelScope.launch {
            delay(350)
            loadFirstPage(api)
        }
    }

    override fun setShowArchived(show: Boolean) {
        _state.update { it.copy(showArchived = show) }
        loadFirstPage(api)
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
        viewModelScope.launch {
            try {
                api.archiveSession(id, archived)
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                _state.update { state -> state.copy(error = errorMessage(failure, R.string.error_archive_chat)) }
            }
        }
    }

    override fun delete(id: String) {
        viewModelScope.launch {
            try {
                api.deleteSession(id)
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                _state.update { state -> state.copy(error = errorMessage(failure, R.string.error_delete_chat)) }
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
