package dev.bangent.app.ui.files

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.indication
import androidx.compose.foundation.interaction.MutableInteractionSource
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
import androidx.compose.foundation.text.selection.DisableSelection
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.ChatBubbleOutline
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.Folder
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.bangent.app.R
import dev.bangent.app.data.DiffLineKind
import dev.bangent.app.data.diffStats
import dev.bangent.app.data.parseDiff
import dev.bangent.app.ui.components.BitmapPreviewDialog
import dev.bangent.app.ui.components.CopyActionButton
import dev.bangent.app.ui.components.DotLattice
import dev.bangent.app.ui.components.Field
import dev.bangent.app.ui.components.Hairline
import dev.bangent.app.ui.components.IconAction
import dev.bangent.app.ui.components.InlineError
import dev.bangent.app.ui.components.MarkdownText
import dev.bangent.app.ui.components.QuietButton
import dev.bangent.app.ui.components.SecondaryButton
import dev.bangent.app.ui.components.pressScale
import dev.bangent.app.ui.theme.Bangent
import dev.bangent.app.ui.theme.Motion
import dev.bangent.app.ui.theme.Radius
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
fun FilesScreen(viewModel: FilesViewModel, onClose: () -> Unit, onOpenChat: (String) -> Unit) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    FilesScreen(state, viewModel, onClose, onOpenChat)
}

@Composable
fun FilesScreen(state: FilesUiState, viewModel: FilesActions, onClose: () -> Unit, onOpenChat: ((String) -> Unit)? = null) {
    val viewing = state.viewing
    BackHandler(enabled = viewing != null, onBack = viewModel::back)
    Column(
        Modifier
            .fillMaxSize()
            .background(Bangent.colors.paper)
            .statusBarsPadding()
            .navigationBarsPadding(),
    ) {
        AnimatedContent(
            targetState = viewing,
            transitionSpec = { fadeIn(Motion.fast()) togetherWith fadeOut(Motion.fast()) },
            label = "filesView",
            modifier = Modifier.fillMaxSize(),
        ) { currentPath ->
            Column(Modifier.fillMaxSize()) {
                if (currentPath == null) {
                    Tree(state, viewModel, onClose, onOpenChat)
                } else {
                    Viewer(
                        path = currentPath,
                        content = state.content,
                        onBack = viewModel::back,
                        onRefresh = viewModel::refresh,
                    )
                }
            }
        }
    }
}

@Composable
private fun Tree(state: FilesUiState, viewModel: FilesActions, onClose: () -> Unit, onOpenChat: ((String) -> Unit)?) {
    val colors = Bangent.colors
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 56.dp)
            .padding(horizontal = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        IconAction(Icons.AutoMirrored.Outlined.ArrowBack, stringResource(R.string.back), onClose)
        Text(
            stringResource(R.string.files),
            style = TextStyles.heading,
            color = colors.ink,
            modifier = Modifier
                .weight(1f)
                .padding(horizontal = 4.dp),
        )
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
    LazyColumn(
        Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = 8.dp, end = 8.dp, top = 8.dp, bottom = 24.dp),
    ) {
        if (state.query.isBlank()) {
            val recent = (state.directories[""] as? Listing.Loaded)?.recent.orEmpty().take(4)
            if (recent.isNotEmpty()) item {
                Column(Modifier.padding(bottom = 12.dp)) {
                    Text(
                        stringResource(R.string.files_recent_edits),
                        style = TextStyles.caption,
                        color = colors.ink2,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                    )
                    for (edit in recent) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Entry(
                                edit.path, depth = 0, folder = false, expanded = false,
                                modifier = Modifier.weight(1f), overflow = TextOverflow.MiddleEllipsis,
                            ) { viewModel.open(edit.path) }
                            if (onOpenChat != null && edit.sessionId != state.sessionId) {
                                IconAction(
                                    Icons.Outlined.ChatBubbleOutline,
                                    stringResource(R.string.files_open_source_chat, edit.title),
                                    onClick = { onOpenChat(edit.sessionId) },
                                )
                            }
                        }
                    }
                }
            }
            directory("", 0, state, viewModel)
        } else {
            val results = state.results
            when {
                results == null -> item { LoadingRow() }
                state.searchFailed -> item {
                    InlineError(stringResource(R.string.files_listing_failed), Modifier.padding(8.dp))
                }
                results.isEmpty() -> item { Note(stringResource(R.string.files_none)) }
                else -> items(results, key = { "q:$it" }) { path ->
                    Entry(path, depth = 0, folder = false, expanded = false) { viewModel.open(path) }
                }
            }
        }
    }
}

private fun LazyListScope.directory(path: String, depth: Int, state: FilesUiState, viewModel: FilesActions) {
    when (val listing = state.directories[path]) {
        null, Listing.Loading -> item(key = "loading:$path") { LoadingRow(depth) }
        Listing.Failed -> item(key = "failed:$path") {
            InlineError(
                stringResource(R.string.files_listing_failed),
                Modifier.padding(start = 8.dp + 16.dp * depth, top = 8.dp, end = 8.dp),
            )
        }
        is Listing.Loaded -> {
            if (listing.entries.isEmpty()) item(key = "empty:$path") { Note(stringResource(R.string.files_none), depth) }
            for (entry in listing.entries) {
                val child = if (path.isEmpty()) entry.name else "$path/${entry.name}"
                val expanded = child in state.expanded
                item(key = child) {
                    Entry(entry.name, depth, entry.folder, expanded) {
                        if (entry.folder) viewModel.toggle(child) else viewModel.open(child)
                    }
                }
                if (entry.folder && expanded) directory(child, depth + 1, state, viewModel)
            }
        }
    }
}

@Composable
private fun Entry(
    name: String,
    depth: Int,
    folder: Boolean,
    expanded: Boolean,
    modifier: Modifier = Modifier,
    overflow: TextOverflow = TextOverflow.Ellipsis,
    onClick: () -> Unit,
) {
    val colors = Bangent.colors
    val source = remember { MutableInteractionSource() }
    val chevronAngle by animateFloatAsState(
        targetValue = if (expanded) 90f else 0f,
        animationSpec = Motion.fast(),
        label = "folderChevron",
    )
    Row(
        modifier
            .fillMaxWidth()
            .heightIn(min = 44.dp)
            .clickable(source, indication = null, role = Role.Button, onClick = onClick)
            .pressScale(source)
            .clip(Radius.sm)
            .indication(source, ripple(color = colors.ink))
            .padding(start = 8.dp + 16.dp * depth, end = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        if (folder) {
            Icon(
                imageVector = Icons.AutoMirrored.Outlined.KeyboardArrowRight,
                contentDescription = null,
                tint = colors.ink2,
                modifier = Modifier
                    .size(16.dp)
                    .rotate(chevronAngle),
            )
            Icon(Icons.Outlined.Folder, null, tint = colors.ink2, modifier = Modifier.size(16.dp))
        } else {
            Box(Modifier.size(16.dp))
            Icon(Icons.Outlined.Description, null, tint = colors.ink2, modifier = Modifier.size(16.dp))
        }
        Text(
            name,
            style = TextStyles.mono,
            color = colors.ink,
            maxLines = 1,
            overflow = overflow,
        )
    }
}

@Composable
private fun LoadingRow(depth: Int = 0) {
    val colors = Bangent.colors
    Row(
        Modifier.padding(start = 8.dp + 16.dp * depth, top = 12.dp, bottom = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        DotLattice(size = 14.dp, color = colors.ink2, label = null)
        Text(stringResource(R.string.loading), style = TextStyles.caption, color = colors.ink2)
    }
}

@Composable
private fun Note(text: String, depth: Int = 0) {
    Text(
        text,
        style = TextStyles.caption,
        color = Bangent.colors.ink2,
        modifier = Modifier.padding(start = 8.dp + 16.dp * depth, top = 12.dp, bottom = 12.dp),
    )
}

@Composable
private fun Viewer(path: String, content: FileContent, onBack: () -> Unit, onRefresh: () -> Unit) {
    val colors = Bangent.colors
    var natural by rememberSaveable(path) { mutableStateOf(false) }
    var showRawMarkdown by rememberSaveable(path) { mutableStateOf(false) }
    var fullscreenImage by remember(path) { mutableStateOf(false) }

    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 56.dp)
            .padding(horizontal = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        IconAction(Icons.AutoMirrored.Outlined.ArrowBack, stringResource(R.string.files), onBack)
        Text(
            path,
            style = TextStyles.mono,
            color = colors.ink,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier
                .weight(1f)
                .padding(horizontal = 4.dp),
        )
        if (content is FileContent.Text && content.text.isNotEmpty()) {
            CopyActionButton(
                textToCopy = content.text,
                copyDescription = stringResource(R.string.files_copy),
                copiedDescription = stringResource(R.string.reading_copied),
                showCopiedLabel = false,
            )
        }
        IconAction(Icons.Outlined.Refresh, stringResource(R.string.files_refresh), onRefresh)
    }
    Hairline()

    when (content) {
        is FileContent.Text -> TextMetaStrip(
            content = content,
            showRawMarkdown = showRawMarkdown,
            onToggleMarkdown = { showRawMarkdown = !showRawMarkdown },
        )

        is FileContent.Image -> ImageMetaStrip(
            content = content,
            natural = natural,
            onToggleScale = { natural = !natural },
        )

        else -> Unit
    }

    Box(Modifier.fillMaxSize()) {
        when (content) {
            FileContent.Loading -> DotLattice(
                size = 24.dp,
                color = colors.ink2,
                label = stringResource(R.string.loading),
                modifier = Modifier.align(Alignment.Center),
            )

            is FileContent.Failed -> FailedNotice(
                messageRes = content.message,
                onRefresh = onRefresh,
            )

            is FileContent.Text -> when {
                content.text.isEmpty() -> Note(
                    stringResource(R.string.files_empty),
                    depth = 1,
                )

                content.kind == TextPreviewKind.Markdown && !showRawMarkdown -> MarkdownFileViewer(content)
                else -> CodeFileViewer(
                    content = content,
                    colorizeDiff = content.kind == TextPreviewKind.Diff,
                )
            }

            is FileContent.Image -> {
                val bitmap = remember(content) { content.bitmap.asImageBitmap() }
                if (natural) {
                    Box(
                        Modifier
                            .fillMaxSize()
                            .verticalScroll(rememberScrollState())
                            .horizontalScroll(rememberScrollState()),
                    ) {
                        Image(bitmap, contentDescription = path, contentScale = ContentScale.None)
                    }
                } else {
                    val source = remember { MutableInteractionSource() }
                    Box(
                        Modifier
                            .fillMaxSize()
                            .padding(16.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Image(
                            bitmap = bitmap,
                            contentDescription = stringResource(R.string.files_zoom_image),
                            contentScale = ContentScale.Fit,
                            modifier = Modifier
                                .fillMaxSize()
                                .clickable(
                                    interactionSource = source,
                                    indication = null,
                                    role = Role.Button,
                                    onClick = { fullscreenImage = true },
                                )
                                .pressScale(source)
                                .clip(Radius.md)
                                .indication(source, ripple(color = colors.ink)),
                        )
                    }
                }
                if (fullscreenImage) {
                    BitmapPreviewDialog(
                        bitmap = content.bitmap,
                        loading = false,
                        contentDescription = path,
                        onDismiss = { fullscreenImage = false },
                        key = content,
                    )
                }
            }
        }
    }
}

@Composable
private fun TextMetaStrip(
    content: FileContent.Text,
    showRawMarkdown: Boolean,
    onToggleMarkdown: () -> Unit,
) {
    val colors = Bangent.colors
    val linesLabel = stringResource(R.string.files_lines, content.totalLines)
    val sizeLabel = remember(content.totalBytes) {
        if (content.totalBytes > 0) formatFileSize(content.totalBytes.toLong()) else null
    }
    val stats = remember(content.text, content.kind) {
        if (content.kind == TextPreviewKind.Diff) diffStats(content.text) else null
    }
    val label = buildAnnotatedString {
        val parts = mutableListOf<String>()
        content.language?.takeIf { it.isNotBlank() }?.let { parts += it }
        if (content.totalLines > 0) parts += linesLabel
        sizeLabel?.let { parts += it }
        append(parts.joinToString(" · "))
        if (stats != null && (stats.added > 0 || stats.removed > 0)) {
            if (parts.isNotEmpty()) append(" · ")
            if (stats.added > 0) {
                withStyle(SpanStyle(color = colors.ok)) { append("+${stats.added}") }
            }
            if (stats.added > 0 && stats.removed > 0) append(" ")
            if (stats.removed > 0) {
                withStyle(SpanStyle(color = colors.bad)) { append("-${stats.removed}") }
            }
        }
    }
    if (label.isEmpty() && content.kind != TextPreviewKind.Markdown) return
    Row(
        Modifier
            .fillMaxWidth()
            .background(colors.paper)
            .padding(start = 16.dp, end = 8.dp, top = 2.dp, bottom = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(
            text = label,
            style = TextStyles.mono,
            color = colors.ink2,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier
                .weight(1f)
                .padding(vertical = 8.dp),
        )
        if (content.kind == TextPreviewKind.Markdown) {
            QuietButton(
                text = stringResource(if (showRawMarkdown) R.string.files_rendered else R.string.files_source),
                onClick = onToggleMarkdown,
            )
        }
    }
    Hairline()
}

@Composable
private fun ImageMetaStrip(
    content: FileContent.Image,
    natural: Boolean,
    onToggleScale: () -> Unit,
) {
    val colors = Bangent.colors
    val meta = remember(content.width, content.height, content.totalBytes) {
        buildList {
            if (content.width > 0 && content.height > 0) add("${content.width}×${content.height}")
            if (content.totalBytes > 0) add(formatFileSize(content.totalBytes.toLong()))
        }.joinToString(" · ")
    }
    Row(
        Modifier
            .fillMaxWidth()
            .background(colors.paper)
            .padding(start = 16.dp, end = 8.dp, top = 2.dp, bottom = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(
            text = meta,
            style = TextStyles.mono,
            color = colors.ink2,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        QuietButton(
            text = stringResource(if (natural) R.string.files_fit else R.string.files_actual_size),
            onClick = onToggleScale,
        )
    }
    Hairline()
}

@Composable
private fun MarkdownFileViewer(content: FileContent.Text) {
    val colors = Bangent.colors
    Column(
        Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 14.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        SelectionContainer {
            MarkdownText(
                text = content.text,
                color = colors.ink,
            )
        }
        if (content.truncated) {
            TruncationNotice(content)
        }
    }
}

@Composable
private fun CodeFileViewer(content: FileContent.Text, colorizeDiff: Boolean) {
    val colors = Bangent.colors
    val lineCount = remember(content.text) {
        if (content.text.isEmpty()) 0 else content.text.count { it == '\n' } + 1
    }
    val lineNumbers = remember(lineCount) {
        buildString {
            for (line in 1..lineCount) {
                if (line > 1) append('\n')
                append(line)
            }
        }
    }
    val styledDiff: AnnotatedString? = remember(
        content.text,
        colorizeDiff,
        colors.ink,
        colors.ink2,
        colors.ok,
        colors.bad,
    ) {
        if (!colorizeDiff) {
            null
        } else {
            val parsed = parseDiff(content.text, maxLines = null)
            buildAnnotatedString {
                parsed.lines.forEachIndexed { index, line ->
                    if (index > 0) append('\n')
                    val tone = when (line.kind) {
                        DiffLineKind.Meta -> colors.ink2
                        DiffLineKind.Added -> colors.ok
                        DiffLineKind.Removed -> colors.bad
                        DiffLineKind.Context -> colors.ink
                    }
                    withStyle(SpanStyle(color = tone)) { append(line.text) }
                }
            }
        }
    }
    val hairlineColor = colors.hairline

    Column(
        Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState()),
    ) {
        Row(
            Modifier
                .fillMaxWidth()
                .background(colors.paper),
        ) {
            DisableSelection {
                Text(
                    text = lineNumbers,
                    style = TextStyles.mono,
                    color = colors.ink2.copy(alpha = 0.72f),
                    textAlign = TextAlign.End,
                    modifier = Modifier
                        .background(colors.surface2.copy(alpha = 0.45f))
                        .drawBehind {
                            val stroke = 1.dp.toPx()
                            drawLine(
                                color = hairlineColor,
                                start = Offset(size.width - stroke / 2f, 0f),
                                end = Offset(size.width - stroke / 2f, size.height),
                                strokeWidth = stroke,
                            )
                        }
                        .padding(start = 12.dp, end = 10.dp, top = 12.dp, bottom = 16.dp),
                )
            }
            SelectionContainer(Modifier.weight(1f)) {
                val codeModifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(start = 12.dp, end = 16.dp, top = 12.dp, bottom = 16.dp)
                if (styledDiff != null) {
                    Text(
                        text = styledDiff,
                        style = TextStyles.mono,
                        color = colors.ink,
                        softWrap = false,
                        modifier = codeModifier,
                    )
                } else {
                    Text(
                        text = content.text,
                        style = TextStyles.mono,
                        color = colors.ink,
                        softWrap = false,
                        modifier = codeModifier,
                    )
                }
            }
        }
        if (content.truncated) {
            TruncationNotice(
                content = content,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
            )
        }
    }
}

@Composable
private fun TruncationNotice(content: FileContent.Text, modifier: Modifier = Modifier) {
    val colors = Bangent.colors
    val sizeText = remember(content.totalBytes) { formatFileSize(content.totalBytes.toLong()) }
    Row(
        modifier
            .fillMaxWidth()
            .clip(Radius.md)
            .background(colors.surface2)
            .border(1.dp, colors.hairline, Radius.md)
            .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Icon(
            imageVector = Icons.Outlined.WarningAmber,
            contentDescription = null,
            tint = colors.ember,
            modifier = Modifier.size(16.dp),
        )
        Text(
            text = stringResource(R.string.files_truncated, content.shownLines, content.totalLines, sizeText),
            style = TextStyles.caption,
            color = colors.ink2,
        )
    }
}

@Composable
private fun FailedNotice(messageRes: Int, onRefresh: () -> Unit) {
    val colors = Bangent.colors
    val isInformational = messageRes == R.string.files_binary || messageRes == R.string.files_too_large
    Column(
        Modifier
            .fillMaxWidth()
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        if (isInformational) {
            val detailRes = if (messageRes == R.string.files_binary) {
                R.string.files_binary_detail
            } else {
                R.string.files_too_large_detail
            }
            val icon = if (messageRes == R.string.files_binary) {
                Icons.Outlined.Description
            } else {
                Icons.Outlined.WarningAmber
            }
            Column(
                Modifier
                    .fillMaxWidth()
                    .clip(Radius.lg)
                    .background(colors.surface)
                    .border(1.dp, colors.hairline, Radius.lg)
                    .padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Icon(
                        imageVector = icon,
                        contentDescription = null,
                        tint = colors.ink2,
                        modifier = Modifier.size(18.dp),
                    )
                    Text(
                        text = stringResource(messageRes),
                        style = TextStyles.heading,
                        color = colors.ink,
                    )
                }
                Text(
                    text = stringResource(detailRes),
                    style = TextStyles.body,
                    color = colors.ink2,
                )
            }
        } else {
            InlineError(stringResource(messageRes))
            Text(
                text = stringResource(R.string.files_unavailable_detail),
                style = TextStyles.caption,
                color = colors.ink2,
            )
            SecondaryButton(
                text = stringResource(R.string.files_retry),
                onClick = onRefresh,
            )
        }
    }
}
