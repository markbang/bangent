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
    val error: String? = null,
) {
    val visible: List<SessionSummaryDto>
        get() = sessions
            .filter { project == null || it.project == project }
            .filter { showArchived || !it.archived }
            .filter { query.isBlank() || it.title.contains(query, ignoreCase = true) || it.project.contains(query, ignoreCase = true) }
            .sortedByDescending { it.updatedAt }
}

class SessionsViewModel(private val container: AppContainer) : ViewModel() {
    private val _state = MutableStateFlow(SessionsUiState())
    val state: StateFlow<SessionsUiState> = _state.asStateFlow()

    private val api: ApiClient? get() = container.api
    private var listenJob: Job? = null

    init {
        refresh()
        viewModelScope.launch { loadProjects() }
    }

    fun refresh() {
        val client = api ?: return
        _state.update { it.copy(loading = true) }
        viewModelScope.launch {
            try {
                val sessions = client.sessions().sessions
                _state.update { it.copy(sessions = sessions, loading = false, error = null) }
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                _state.update { it.copy(loading = false, error = failure.message ?: "Could not load chats.") }
            }
        }
        listen(client)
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
        _state.update { state ->
            when (event.type) {
                "snapshot" -> state.copy(sessions = event.sessions ?: state.sessions, loading = false)
                "upsert" -> {
                    val session = event.session ?: return@update state
                    val next = state.sessions.filterNot { it.id == session.id } + session
                    state.copy(sessions = next.sortedByDescending { it.updatedAt }, loading = false)
                }

                "remove" -> state.copy(sessions = state.sessions.filterNot { it.id == event.id })
                else -> state
            }
        }
    }

    private suspend fun loadProjects() {
        val client = api ?: return
        runCatching { client.projects().projects }
            .onSuccess { projects -> _state.update { it.copy(projects = projects) } }
    }

    fun setProject(project: String?) = _state.update { it.copy(project = project) }

    fun setQuery(query: String) = _state.update { it.copy(query = query) }

    fun setShowArchived(show: Boolean) = _state.update { it.copy(showArchived = show) }

    fun createSession(onCreated: (String) -> Unit) {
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

    fun createProject(name: String) {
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

    fun rename(id: String, title: String) {
        val client = api ?: return
        viewModelScope.launch {
            runCatching { client.renameSession(id, title) }
                .onFailure { _state.update { state -> state.copy(error = it.message ?: "Could not rename that chat.") } }
        }
    }

    fun archive(id: String, archived: Boolean) {
        val client = api ?: return
        viewModelScope.launch {
            runCatching { client.archiveSession(id, archived) }
                .onFailure { _state.update { state -> state.copy(error = it.message ?: "Could not archive that chat.") } }
        }
    }

    fun delete(id: String) {
        val client = api ?: return
        viewModelScope.launch {
            runCatching { client.deleteSession(id) }
                .onFailure { _state.update { state -> state.copy(error = it.message ?: "Could not delete that chat.") } }
        }
    }

    fun dismissError() = _state.update { it.copy(error = null) }

    class Factory(private val container: AppContainer) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T = SessionsViewModel(container) as T
    }
}
