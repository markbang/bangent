package dev.bangent.app.ui.files

import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Folder
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material.icons.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.bangent.app.R
import dev.bangent.app.ui.components.DotLattice
import dev.bangent.app.ui.components.Field
import dev.bangent.app.ui.components.IconAction
import dev.bangent.app.ui.components.InlineError
import dev.bangent.app.ui.components.QuietButton
import dev.bangent.app.ui.theme.Bangent
import dev.bangent.app.ui.theme.TextStyles

/** What the files screen can ask for; the screen itself holds no file state. */
interface FilesActions {
    fun toggle(dir: String)
    fun setQuery(query: String)
    fun open(path: String)
    fun refresh()
    fun back()
}

@Composable
fun FilesScreen(viewModel: FilesViewModel, onClose: () -> Unit) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    FilesScreen(state, viewModel, onClose)
}

@Composable
fun FilesScreen(state: FilesUiState, viewModel: FilesActions, onClose: () -> Unit) {
    val viewing = state.viewing
    BackHandler(enabled = viewing != null, onBack = viewModel::back)
    Column(
        Modifier
            .fillMaxSize()
            .background(Bangent.colors.paper)
            .statusBarsPadding()
            .navigationBarsPadding(),
    ) {
        if (viewing == null) {
            Tree(state, viewModel, onClose)
        } else {
            Viewer(viewing, state.content, onBack = viewModel::back, onRefresh = viewModel::refresh)
        }
    }
}

@Composable
private fun Tree(state: FilesUiState, viewModel: FilesActions, onClose: () -> Unit) {
    val colors = Bangent.colors
    Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        IconAction(Icons.AutoMirrored.Outlined.ArrowBack, stringResource(R.string.back), onClose)
        Text(stringResource(R.string.files), style = TextStyles.heading, color = colors.ink, modifier = Modifier.weight(1f).padding(horizontal = 4.dp))
    }
    Field(
        value = state.query,
        onValueChange = viewModel::setQuery,
        label = null,
        placeholder = stringResource(R.string.files_search),
        leading = { Icon(Icons.Outlined.Search, null, tint = colors.ink2, modifier = Modifier.size(18.dp)) },
        trailing = if (state.query.isNotEmpty()) {
            { IconAction(Icons.Outlined.Close, stringResource(R.string.close), onClick = { viewModel.setQuery("") }) }
        } else {
            null
        },
        modifier = Modifier.padding(horizontal = 16.dp),
    )
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(start = 8.dp, end = 8.dp, top = 8.dp, bottom = 24.dp)) {
        if (state.query.isBlank()) {
            directory("", 0, state, viewModel)
        } else {
            val results = state.results
            when {
                results == null -> item { Note(stringResource(R.string.loading)) }
                state.searchFailed -> item { InlineError(stringResource(R.string.files_listing_failed), Modifier.padding(8.dp)) }
                results.isEmpty() -> item { Note(stringResource(R.string.files_none)) }
                else -> items(results, key = { "q:$it" }) { path -> Entry(path, depth = 0, folder = false, expanded = false) { viewModel.open(path) } }
            }
        }
    }
}

private fun LazyListScope.directory(path: String, depth: Int, state: FilesUiState, viewModel: FilesActions) {
    when (val listing = state.directories[path]) {
        null, Listing.Loading -> item(key = "loading:$path") { Note(stringResource(R.string.loading), depth) }
        Listing.Failed -> item(key = "failed:$path") { InlineError(stringResource(R.string.files_listing_failed), Modifier.padding(start = 8.dp + 16.dp * depth, top = 8.dp)) }
        is Listing.Loaded -> {
            if (listing.entries.isEmpty()) item(key = "empty:$path") { Note(stringResource(R.string.files_none), depth) }
            for (entry in listing.entries) {
                val child = if (path.isEmpty()) entry.name else "$path/${entry.name}"
                val expanded = child in state.expanded
                item(key = child) {
                    Entry(entry.name, depth, entry.folder, expanded) { if (entry.folder) viewModel.toggle(child) else viewModel.open(child) }
                }
                if (entry.folder && expanded) directory(child, depth + 1, state, viewModel)
            }
        }
    }
}

@Composable
private fun Entry(name: String, depth: Int, folder: Boolean, expanded: Boolean, onClick: () -> Unit) {
    val colors = Bangent.colors
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 44.dp)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(start = 8.dp + 16.dp * depth, end = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        if (folder) {
            Icon(if (expanded) Icons.Outlined.KeyboardArrowDown else Icons.Outlined.KeyboardArrowRight, null, tint = colors.ink2, modifier = Modifier.size(16.dp))
            Icon(Icons.Outlined.Folder, null, tint = colors.ink2, modifier = Modifier.size(16.dp))
        } else {
            Box(Modifier.size(16.dp))
        }
        Text(name, style = TextStyles.mono, color = colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
private fun Note(text: String, depth: Int = 0) {
    Text(text, style = TextStyles.caption, color = Bangent.colors.ink2, modifier = Modifier.padding(start = 8.dp + 16.dp * depth, top = 12.dp, bottom = 12.dp))
}

@Composable
private fun Viewer(path: String, content: FileContent, onBack: () -> Unit, onRefresh: () -> Unit) {
    val colors = Bangent.colors
    var natural by remember(path) { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        IconAction(Icons.AutoMirrored.Outlined.ArrowBack, stringResource(R.string.files), onBack)
        Text(path, style = TextStyles.mono, color = colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f).padding(horizontal = 4.dp))
        if (content is FileContent.Image) QuietButton("1:1", onClick = { natural = !natural })
        IconAction(Icons.Outlined.Refresh, stringResource(R.string.files_refresh), onRefresh)
    }
    Box(Modifier.fillMaxSize()) {
        when (content) {
            FileContent.Loading -> DotLattice(size = 24.dp, color = colors.ink2, label = stringResource(R.string.loading), modifier = Modifier.align(Alignment.Center))
            is FileContent.Failed -> InlineError(stringResource(content.message), Modifier.padding(16.dp))
            is FileContent.Text -> SelectionContainer {
                Text(
                    content.text,
                    style = TextStyles.mono,
                    color = colors.ink,
                    softWrap = false,
                    modifier = Modifier
                        .fillMaxSize()
                        .verticalScroll(rememberScrollState())
                        .horizontalScroll(rememberScrollState())
                        .padding(16.dp),
                )
            }
            is FileContent.Image -> {
                val bitmap = remember(content) { content.bitmap.asImageBitmap() }
                if (natural) {
                    Box(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).horizontalScroll(rememberScrollState())) {
                        Image(bitmap, contentDescription = path, contentScale = ContentScale.None)
                    }
                } else {
                    Image(bitmap, contentDescription = path, contentScale = ContentScale.Fit, modifier = Modifier.fillMaxSize().padding(16.dp))
                }
            }
            is FileContent.Html -> StaticPage(content.html)
        }
    }
}

/**
 * A model-written page, shown inert: no script, no network, no file or content access, and no origin, so it can neither run
 * nor reach the server with the app's cookies. Its relative images and stylesheets therefore do not load.
 */
@Composable
private fun StaticPage(html: String) {
    AndroidView(
        factory = { context ->
            WebView(context).apply {
                settings.javaScriptEnabled = false
                settings.blockNetworkLoads = true
                settings.allowFileAccess = false
                settings.allowContentAccess = false
                settings.domStorageEnabled = false
                settings.databaseEnabled = false
                settings.setGeolocationEnabled(false)
                settings.saveFormData = false
                webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true
                }
            }
        },
        update = { it.loadDataWithBaseURL(null, html, "text/html", "utf-8", null) },
        onRelease = { it.destroy() },
        modifier = Modifier.fillMaxSize(),
    )
}
