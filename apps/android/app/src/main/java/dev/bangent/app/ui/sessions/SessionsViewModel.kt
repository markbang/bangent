package dev.bangent.app.ui.sessions

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import dev.bangent.app.AppContainer
import dev.bangent.app.data.ApiClient
import dev.bangent.app.data.AppFailure
import dev.bangent.app.data.AppPreferences
import dev.bangent.app.data.ProjectDto
import dev.bangent.app.data.SessionListEvent
import dev.bangent.app.data.SessionSummaryDto
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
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
) {
    val visible: List<SessionSummaryDto>
        get() = sessions
            .filter { project == null || it.project == project }
            .filter { showArchived || !it.archived }
            .filter { query.isBlank() || it.title.contains(query, ignoreCase = true) || it.project.contains(query, ignoreCase = true) }
            .sortedByDescending { it.updatedAt }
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

class SessionsViewModel(private val container: AppContainer) : ViewModel(), SessionsActions {
    private val _state = MutableStateFlow(SessionsUiState())
    val state: StateFlow<SessionsUiState> = _state.asStateFlow()

    private val api: ApiClient? get() = container.api
    private var listenJob: Job? = null
    private var pageJob: Job? = null
    private var queryJob: Job? = null

    init {
        refresh()
        viewModelScope.launch { loadProjects() }
    }

    override fun refresh() {
        val client = api ?: return
        _state.update { it.copy(loading = true) }
        loadFirstPage(client)
        listen(client)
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
                _state.update { it.copy(loading = false, loadingMore = false, error = failure.message ?: "Could not load chats.") }
            }
        }
    }

    private fun listen(client: ApiClient) {
        listenJob?.cancel()
        listenJob = viewModelScope.launch {
            while (isActive) {
                try {
                    client.sessionListEvents().collect { event ->
                        if (event.data.isBlank()) return@collect
                        val parsed = runCatching {
                            AppPreferences.json.decodeFromString<SessionListEvent>(event.data)
                        }.getOrNull() ?: return@collect
                        apply(parsed)
                    }
                } catch (failure: CancellationException) {
                    throw failure
                } catch (failure: AppFailure) {
                    if (failure is AppFailure.Unauthorized) return@launch
                    delay(1500)
                }
            }
        }
    }

    private fun apply(event: SessionListEvent) {
        when (event.type) {
            "ready" -> api?.let { loadFirstPage(it) }
            "upsert" -> _state.update { state ->
                val session = event.session ?: return@update state
                val next = state.sessions.filterNot { it.id == session.id } + session
                state.copy(sessions = next.sortedByDescending { it.updatedAt }, loading = false)
            }

            "remove" -> _state.update { state -> state.copy(sessions = state.sessions.filterNot { it.id == event.id }) }
        }
    }

    override fun loadMore() {
        val client = api ?: return
        val current = _state.value
        val cursor = current.nextCursor ?: return
        if (current.loadingMore) return
        _state.update { it.copy(loadingMore = true) }
        viewModelScope.launch {
            try {
                val page = client.sessions(before = cursor, query = current.query, limit = PageSize)
                _state.update { state ->
                    state.copy(
                        sessions = (state.sessions + page.sessions).distinctBy { it.id },
                        nextCursor = page.nextCursor,
                        loadingMore = false,
                    )
                }
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                _state.update { it.copy(loadingMore = false, error = failure.message ?: "Could not load more chats.") }
            }
        }
    }

    private suspend fun loadProjects() {
        val client = api ?: return
        runCatching { client.projects().projects }
            .onSuccess { projects -> _state.update { it.copy(projects = projects) } }
    }

    override fun setProject(project: String?) = _state.update { it.copy(project = project) }

    override fun setQuery(query: String) {
        _state.update { it.copy(query = query) }
        queryJob?.cancel()
        queryJob = viewModelScope.launch {
            delay(350)
            api?.let { loadFirstPage(it) }
        }
    }

    override fun setShowArchived(show: Boolean) {
        _state.update { it.copy(showArchived = show) }
        api?.let { loadFirstPage(it) }
    }

    override fun createSession(onCreated: (String) -> Unit) {
        val client = api ?: return
        if (_state.value.creating) return
        _state.update { it.copy(creating = true) }
        viewModelScope.launch {
            try {
                val session = client.createSession(_state.value.project).session
                _state.update { it.copy(creating = false) }
                onCreated(session.id)
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                _state.update { it.copy(creating = false, error = failure.message ?: "Could not start a chat.") }
            }
        }
    }

    override fun createProject(name: String) {
        val client = api ?: return
        val trimmed = name.trim()
        if (trimmed.isEmpty()) return
        viewModelScope.launch {
            try {
                val project = client.createProject(trimmed).project
                _state.update { it.copy(projects = it.projects + project, project = project.id) }
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                _state.update { it.copy(error = failure.message ?: "Could not create that project.") }
            }
        }
    }

    override fun deleteProject(id: String) {
        val client = api ?: return
        viewModelScope.launch {
            try {
                client.deleteProject(id)
                _state.update { state ->
                    state.copy(
                        projects = state.projects.filterNot { it.id == id },
                        project = state.project.takeIf { it != id },
                        sessions = state.sessions.filterNot { it.project == id },
                    )
                }
                loadFirstPage(client)
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                _state.update { it.copy(error = failure.message ?: "Could not delete that project.") }
            }
        }
    }

    override fun rename(id: String, title: String) {
        val client = api ?: return
        viewModelScope.launch {
            runCatching { client.renameSession(id, title) }
                .onFailure { _state.update { state -> state.copy(error = it.message ?: "Could not rename that chat.") } }
        }
    }

    override fun archive(id: String, archived: Boolean) {
        val client = api ?: return
        viewModelScope.launch {
            runCatching { client.archiveSession(id, archived) }
                .onFailure { _state.update { state -> state.copy(error = it.message ?: "Could not archive that chat.") } }
        }
    }

    override fun delete(id: String) {
        val client = api ?: return
        viewModelScope.launch {
            runCatching { client.deleteSession(id) }
                .onFailure { _state.update { state -> state.copy(error = it.message ?: "Could not delete that chat.") } }
        }
    }

    override fun dismissError() = _state.update { it.copy(error = null) }

    class Factory(private val container: AppContainer) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T = SessionsViewModel(container) as T
    }

    private companion object {
        const val PageSize = 100
    }
}
