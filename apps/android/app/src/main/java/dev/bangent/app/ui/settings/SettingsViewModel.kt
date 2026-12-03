package dev.bangent.app.ui.settings

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import dev.bangent.app.AppContainer
import dev.bangent.app.data.ExtensionDto
import dev.bangent.app.data.ModelDto
import dev.bangent.app.data.SettingsDto
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

enum class ExtensionWork { Installing, Removing }

data class SettingsUiState(
    val settings: SettingsDto? = null,
    val extensions: List<ExtensionDto> = emptyList(),
    val loadError: String? = null,
    val modelBusy: Boolean = false,
    val modelError: String? = null,
    val extensionWork: ExtensionWork? = null,
    val extensionError: String? = null,
)

/** What Pi makes of its agent directory: the model a new chat starts on, and the extensions it loads. */
class SettingsViewModel(private val container: AppContainer) : ViewModel() {
    private val _state = MutableStateFlow(SettingsUiState())
    val state: StateFlow<SettingsUiState> = _state.asStateFlow()

    init {
        val client = container.api
        if (client != null) {
            viewModelScope.launch {
                try {
                    val settings = async { client.settings() }
                    val extensions = async { client.extensions() }
                    _state.update { it.copy(settings = settings.await(), extensions = extensions.await().extensions) }
                } catch (failure: Throwable) {
                    if (failure is CancellationException) throw failure
                    _state.update { it.copy(loadError = failure.message ?: failure.javaClass.simpleName) }
                }
            }
        }
    }

    fun saveModel(model: ModelDto) {
        val client = container.api ?: return
        if (_state.value.modelBusy) return
        _state.update { it.copy(modelBusy = true, modelError = null) }
        viewModelScope.launch {
            try {
                val saved = client.saveDefaultModel(model.provider, model.id)
                _state.update { it.copy(settings = saved, modelBusy = false) }
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                _state.update { it.copy(modelBusy = false, modelError = failure.message ?: failure.javaClass.simpleName) }
            }
        }
    }

    fun addExtension(name: String, onDone: () -> Unit) = change(ExtensionWork.Installing, onDone) { client -> client.addExtension(name.trim()) }

    fun removeExtension(name: String) = change(ExtensionWork.Removing, {}) { client -> client.removeExtension(name) }

    private fun change(work: ExtensionWork, onDone: () -> Unit, call: suspend (dev.bangent.app.data.ApiClient) -> dev.bangent.app.data.ExtensionsDto) {
        val client = container.api ?: return
        if (_state.value.extensionWork != null) return
        _state.update { it.copy(extensionWork = work, extensionError = null) }
        viewModelScope.launch {
            try {
                val list = call(client).extensions
                _state.update { it.copy(extensions = list, extensionWork = null) }
                onDone()
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                _state.update { it.copy(extensionWork = null, extensionError = failure.message ?: failure.javaClass.simpleName) }
            }
        }
    }

    class Factory(private val container: AppContainer) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T = SettingsViewModel(container) as T
    }
}
