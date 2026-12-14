package dev.bangent.app.ui.files

import android.graphics.Bitmap
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import dev.bangent.app.data.ApiClient
import dev.bangent.app.R
import dev.bangent.app.data.AppFailure
import dev.bangent.app.data.DirectoryEntryDto
import dev.bangent.app.data.RecentEditDto
import dev.bangent.app.ui.components.decodeSampledBitmap
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

sealed interface Listing {
    data object Loading : Listing
    data object Failed : Listing
    data class Loaded(
        val entries: List<DirectoryEntryDto>,
        val recent: List<RecentEditDto> = emptyList(),
    ) : Listing
}

sealed interface FileContent {
    data object Loading : FileContent
    data class Text(
        val text: String,
        val kind: TextPreviewKind = TextPreviewKind.Plain,
        val language: String? = null,
        val totalLines: Int = 0,
        val shownLines: Int = 0,
        val totalBytes: Int = 0,
        val truncated: Boolean = false,
    ) : FileContent

    class Image(
        val bitmap: Bitmap,
        val width: Int = bitmap.width,
        val height: Int = bitmap.height,
        val totalBytes: Int = 0,
    ) : FileContent

    data class Failed(val message: Int) : FileContent
}

data class FilesUiState(
    val directories: Map<String, Listing> = emptyMap(),
    val expanded: Set<String> = emptySet(),
    val query: String = "",
    /** Search results, or null while there is no query or it has not been answered. */
    val results: List<String>? = null,
    val searchFailed: Boolean = false,
    val viewing: String? = null,
    val content: FileContent = FileContent.Loading,
    val sessionId: String = "",
)

/** The session's project files, read-only: a tree, a search, and one file at a time. */
class FilesViewModel(private val api: ApiClient, private val sessionId: String, initial: String?) : ViewModel(), FilesActions {
    private val _state = MutableStateFlow(FilesUiState(sessionId = sessionId))
    val state: StateFlow<FilesUiState> = _state.asStateFlow()
    private var searchJob: Job? = null
    private var fileJob: Job? = null

    init {
        load("")
        if (initial != null) open(initial)
    }

    private fun load(dir: String) {
        _state.update { it.copy(directories = it.directories + (dir to Listing.Loading)) }
        viewModelScope.launch {
            val listing = try {
                val directory = api.directory(sessionId, dir)
                Listing.Loaded(directory.entries, directory.recent)
            } catch (failure: AppFailure) {
                Listing.Failed
            }
            _state.update { it.copy(directories = it.directories + (dir to listing)) }
        }
    }

    override fun toggle(dir: String) {
        val open = dir in _state.value.expanded
        _state.update { it.copy(expanded = if (open) it.expanded - dir else it.expanded + dir) }
        if (!open && _state.value.directories[dir] !is Listing.Loaded) load(dir)
    }

    override fun setQuery(query: String) {
        _state.update { it.copy(query = query, results = null, searchFailed = false) }
        searchJob?.cancel()
        if (query.isBlank()) return
        searchJob = viewModelScope.launch {
            delay(150)
            try {
                val files = api.searchFiles(sessionId, query.trim()).files
                _state.update { it.copy(results = files) }
            } catch (failure: AppFailure) {
                _state.update { it.copy(results = emptyList(), searchFailed = true) }
            }
        }
    }

    override fun open(path: String) {
        _state.update { it.copy(viewing = path, content = FileContent.Loading) }
        fileJob?.cancel()
        fileJob = viewModelScope.launch {
            val content = try {
                val file = api.preview(sessionId, path)
                withContext(Dispatchers.Default) { read(path, file.mediaType, file.bytes) }
            } catch (failure: CancellationException) {
                throw failure
            } catch (failure: AppFailure.Http) {
                FileContent.Failed(
                    when (failure.status) {
                        413 -> R.string.files_too_large
                        415 -> R.string.files_binary
                        else -> R.string.files_unavailable
                    },
                )
            } catch (failure: AppFailure) {
                FileContent.Failed(R.string.files_unavailable)
            }
            _state.update { if (it.viewing == path) it.copy(content = content) else it }
        }
    }

    override fun refresh() {
        _state.value.viewing?.let(::open)
    }

    override fun back() {
        fileJob?.cancel()
        _state.update { it.copy(viewing = null, content = FileContent.Loading) }
    }

    private fun read(path: String, type: String, bytes: ByteArray): FileContent =
        when (val classified = classifyPreview(path, type, bytes)) {
            is PreviewClassification.Text -> {
                val r = classified.result
                FileContent.Text(
                    text = r.text,
                    kind = r.kind,
                    language = r.language,
                    totalLines = r.totalLines,
                    shownLines = r.shownLines,
                    totalBytes = r.totalBytes,
                    truncated = r.truncated,
                )
            }

            PreviewClassification.RasterImage -> decodeSampledBitmap(
                bytes = bytes,
                maxWidth = MAX_IMAGE_PREVIEW_DIMENSION,
                maxHeight = MAX_IMAGE_PREVIEW_DIMENSION,
            )?.let { bitmap ->
                FileContent.Image(
                    bitmap = bitmap,
                    width = bitmap.width,
                    height = bitmap.height,
                    totalBytes = bytes.size,
                )
            } ?: FileContent.Failed(R.string.files_unavailable)

            PreviewClassification.Binary -> FileContent.Failed(R.string.files_binary)
            PreviewClassification.Unsupported -> FileContent.Failed(R.string.files_unavailable)
        }

    class Factory(private val api: ApiClient, private val sessionId: String, private val initial: String?) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T = FilesViewModel(api, sessionId, initial) as T
    }

    private companion object {
        const val MAX_IMAGE_PREVIEW_DIMENSION = 2048
    }
}
