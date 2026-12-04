package dev.bangent.app.ui.chat

import dev.bangent.app.ui.theme.Motion
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.VisibilityThreshold
import androidx.compose.animation.expandHorizontally
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.shrinkHorizontally
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import android.content.ClipboardManager
import android.content.Intent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.animateScrollBy
import androidx.compose.foundation.indication
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Archive
import androidx.compose.material.icons.outlined.FolderOpen
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material.icons.outlined.MoreHoriz
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.bangent.app.R
import dev.bangent.app.data.Block
import dev.bangent.app.data.BuiltinCommand
import dev.bangent.app.data.MAX_ATTACHMENTS
import dev.bangent.app.data.PickedFile
import dev.bangent.app.data.ProjectDto
import dev.bangent.app.data.UserImage
import dev.bangent.app.data.hasClipboardImage
import dev.bangent.app.data.pickedFile
import dev.bangent.app.data.readClipboardImages
import dev.bangent.app.data.TranscriptCache
import dev.bangent.app.data.string
import dev.bangent.app.data.stringList
import dev.bangent.app.ui.components.DotLattice
import dev.bangent.app.ui.components.FileLinks
import dev.bangent.app.ui.components.InlineError
import dev.bangent.app.ui.components.LocalFileLinks
import dev.bangent.app.ui.components.Field
import dev.bangent.app.ui.components.Hairline
import dev.bangent.app.ui.components.IconAction
import dev.bangent.app.ui.components.Menu
import dev.bangent.app.ui.components.MenuItem
import dev.bangent.app.ui.components.PrimaryButton
import dev.bangent.app.ui.components.QuietButton
import dev.bangent.app.ui.components.ReconnectingBanner
import dev.bangent.app.ui.components.Reveal
import dev.bangent.app.ui.components.SecondaryButton
import dev.bangent.app.ui.components.pressScale
import dev.bangent.app.ui.theme.Bangent
import dev.bangent.app.ui.theme.Radius
import dev.bangent.app.ui.theme.TextStyles
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import java.text.NumberFormat

@Composable
fun ChatScreen(viewModel: ChatViewModel, onBack: () -> Unit, onOpen: (String) -> Unit, onFiles: (String?) -> Unit) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    ChatScreen(state = state, actions = viewModel, onBack = onBack, onOpen = onOpen, onFiles = onFiles)
}

@Composable
fun ChatScreen(
    state: ChatUiState,
    actions: ChatActions,
    onBack: () -> Unit,
    onOpen: (String) -> Unit,
    onFiles: (String?) -> Unit,
    hasClipboardImageOverride: Boolean? = null,
    onPasteClipboardImageOverride: (() -> Unit)? = null,
) {
    val snackbar = remember { SnackbarHostState() }
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val scope = rememberCoroutineScope()
    val clipboardUnreadable = stringResource(R.string.attachment_clipboard_unreadable)
    var renaming by rememberSaveable { mutableStateOf(false) }
    var deleting by rememberSaveable { mutableStateOf(false) }
    var usage by rememberSaveable { mutableStateOf(false) }
    var modelPicker by rememberSaveable { mutableStateOf(false) }
    var sharing by rememberSaveable { mutableStateOf(false) }
    var moving by rememberSaveable { mutableStateOf(false) }
    var previewImage by remember { mutableStateOf<UserImage?>(null) }
    var previewAttachment by remember { mutableStateOf<PickedFile?>(null) }
    var scrollToBottomTrigger by remember { mutableIntStateOf(0) }
    var clipboardHasImage by remember(context) { mutableStateOf(hasClipboardImage(context)) }

    DisposableEffect(context, lifecycleOwner, hasClipboardImageOverride) {
        if (hasClipboardImageOverride != null) {
            return@DisposableEffect onDispose {}
        }
        val clipboard = context.getSystemService(ClipboardManager::class.java)
        val refreshClipboard = { clipboardHasImage = hasClipboardImage(context) }
        val clipListener = ClipboardManager.OnPrimaryClipChangedListener { refreshClipboard() }
        val lifecycleObserver = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) refreshClipboard()
        }
        runCatching { clipboard?.addPrimaryClipChangedListener(clipListener) }
        lifecycleOwner.lifecycle.addObserver(lifecycleObserver)
        refreshClipboard()
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(lifecycleObserver)
            runCatching { clipboard?.removePrimaryClipChangedListener(clipListener) }
        }
    }

    val pick = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        actions.attach(uris.mapNotNull { uri -> runCatching { pickedFile(context, uri) }.getOrNull() })
    }
    val pickPhotos = rememberLauncherForActivityResult(
        ActivityResultContracts.PickMultipleVisualMedia(MAX_ATTACHMENTS),
    ) { uris ->
        actions.attach(uris.mapNotNull { uri -> runCatching { pickedFile(context, uri) }.getOrNull() })
    }

    LaunchedEffect(state.opened) {
        val id = state.opened ?: return@LaunchedEffect
        actions.consumeOpened()
        onOpen(id)
    }

    LaunchedEffect(state.error) {
        val message = state.error ?: return@LaunchedEffect
        snackbar.showSnackbar(message)
        actions.dismissError()
    }
    LaunchedEffect(state.deleted) {
        if (state.deleted) onBack()
    }
    LaunchedEffect(state.view.running) {
        if (!state.view.running) actions.loadStats(quiet = true)
    }

    Box(Modifier.fillMaxSize().background(Bangent.colors.paper)) {
        Column(Modifier.fillMaxSize().statusBarsPadding()) {
            ChatTopBar(
                state = state,
                onBack = onBack,
                onRename = { renaming = true },
                onCompact = actions::compact,
                onFiles = { onFiles(null) },
                onShare = { sharing = true },
                onFork = { actions.runCommand(BuiltinCommand.Fork) },
                onClone = { actions.runCommand(BuiltinCommand.Clone) },
                onMove = if (state.hasMessages) null else ({
                    moving = true
                    actions.loadProjects()
                }),
                onArchive = { actions.archive(!state.archived) },
                onDelete = { deleting = true },
            )
            ReconnectingBanner(visible = state.reconnecting)
            ArchivedSessionBanner(
                visible = state.archived,
                busy = state.archiving,
                onRestore = { actions.archive(false) },
            )
            val fileLinks = remember(state.cwd, state.files, actions, onFiles) {
                FileLinks(state.cwd, state.files, actions::askFile) { onFiles(it) }
            }
            CompositionLocalProvider(LocalFileLinks provides fileLinks) {
                Thread(
                    state = state,
                    actions = actions,
                    scrollToBottomTrigger = scrollToBottomTrigger,
                    onPreviewImage = { previewImage = it },
                    modifier = Modifier.weight(1f),
                )
            }
            Column(
                Modifier
                    .fillMaxWidth()
                    .imePadding()
                    .navigationBarsPadding()
                    .padding(start = 12.dp, end = 12.dp, bottom = 8.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                StatusLines(state)
                Ask(state, actions)
                val queue = state.view.queue
                if (queue.steering.isNotEmpty() || queue.followUp.isNotEmpty()) {
                    val parts = listOfNotNull(
                        queue.steering.size.takeIf { it > 0 }?.let { stringResource(R.string.queued_steering, it) },
                        queue.followUp.size.takeIf { it > 0 }?.let { stringResource(R.string.queued_follow_up, it) },
                    )
                    Text(parts.joinToString(" · "), style = TextStyles.caption, color = Bangent.colors.ink2, modifier = Modifier.padding(horizontal = 4.dp))
                }
                val selected = state.choices?.models?.firstOrNull { it.provider == state.provider && (it.id == state.model || it.name == state.model) }
                Composer(
                    draft = state.draft,
                    attachments = state.attachments,
                    running = state.view.running,
                    sending = state.sending,
                    model = selected?.name ?: state.modelName,
                    thinkingLevel = state.thinkingLevel,
                    contextPercent = state.stats?.contextUsage?.takeIf { it.contextWindow > 0 }?.percent?.toInt(),
                    commands = state.choices?.commands.orEmpty(),
                    mentionFiles = state.mentionFiles,
                    onDraftChange = actions::onDraftChange,
                    onSend = { behavior ->
                        scrollToBottomTrigger++
                        actions.send(behavior)
                    },
                    onStop = actions::abort,
                    onAttach = { pick.launch(arrayOf("*/*")) },
                    onAttachPhotos = {
                        pickPhotos.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                    },
                    hasClipboardImage = hasClipboardImageOverride ?: clipboardHasImage,
                    onPasteClipboardImage = {
                        if (onPasteClipboardImageOverride != null) {
                            onPasteClipboardImageOverride()
                        } else {
                            scope.launch {
                                val files = withContext(Dispatchers.IO) { readClipboardImages(context) }
                                if (files.isNotEmpty()) {
                                    actions.attach(files)
                                } else {
                                    clipboardHasImage = hasClipboardImage(context)
                                    snackbar.showSnackbar(clipboardUnreadable)
                                }
                            }
                        }
                    },
                    onPreviewAttachment = { previewAttachment = it },
                    onRemoveAttachment = actions::removeAttachment,
                    onCommand = actions::runCommand,
                    onWantCommands = actions::loadChoices,
                    onMentionQuery = actions::searchMentions,
                    onModel = {
                        modelPicker = true
                        actions.loadChoices()
                    },
                    onUsage = {
                        usage = true
                        actions.loadStats()
                    },
                )
            }
        }
        SnackbarHost(snackbar, Modifier.align(Alignment.BottomCenter).padding(bottom = 96.dp))
    }

    if (modelPicker) {
        ModelPickerSheet(
            state = state,
            onSelectModel = actions::selectModel,
            onSelectThinking = actions::selectThinking,
            onDismiss = { modelPicker = false },
        )
    }

    if (renaming) {
        var title by rememberSaveable { mutableStateOf(state.title) }
        AlertDialog(
            onDismissRequest = { renaming = false },
            title = { Text(stringResource(R.string.rename_chat), style = TextStyles.heading) },
            text = { Field(value = title, onValueChange = { title = it }, label = null) },
            confirmButton = {
                PrimaryButton(
                    text = stringResource(R.string.save),
                    enabled = title.isNotBlank(),
                    onClick = {
                        actions.rename(title)
                        renaming = false
                    },
                )
            },
            dismissButton = { QuietButton(stringResource(R.string.cancel), onClick = { renaming = false }) },
        )
    }

    if (deleting) {
        AlertDialog(
            onDismissRequest = { deleting = false },
            title = { Text(stringResource(R.string.delete_chat_title), style = TextStyles.heading) },
            text = { Text(stringResource(R.string.delete_chat_body), style = TextStyles.body, color = Bangent.colors.ink2) },
            confirmButton = {
                QuietButton(
                    text = stringResource(R.string.delete),
                    danger = true,
                    onClick = {
                        deleting = false
                        actions.delete()
                    },
                )
            },
            dismissButton = { QuietButton(stringResource(R.string.cancel), onClick = { deleting = false }) },
        )
    }

    if (usage) {
        UsageDialog(state, onDismiss = { usage = false })
    }

    if (sharing) {
        ShareDialog(
            shared = state.shared,
            link = actions.sharedPage(),
            onShare = actions::setShared,
            onDismiss = { sharing = false },
        )
    }

    if (moving) {
        MoveDialog(
            current = state.project,
            projects = state.projects,
            onMove = {
                moving = false
                actions.moveTo(it)
            },
            onDismiss = { moving = false },
        )
    }

    previewImage?.let { image ->
        ImagePreviewDialog(image = image, onDismiss = { previewImage = null })
    }

    previewAttachment?.let { file ->
        PendingAttachmentPreviewDialog(file = file, onDismiss = { previewAttachment = null })
    }
}

@Composable
private fun ShareDialog(shared: Boolean, link: String, onShare: (Boolean) -> Unit, onDismiss: () -> Unit) {
    val context = LocalContext.current
    val clipboard = LocalClipboardManager.current
    var copied by remember { mutableStateOf(false) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.share_title), style = TextStyles.heading) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(stringResource(R.string.share_body), style = TextStyles.body, color = Bangent.colors.ink2)
                if (shared) {
                    SelectionContainer { Text(link, style = TextStyles.mono, color = Bangent.colors.iris) }
                }
            }
        },
        confirmButton = {
            if (shared) {
                Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    QuietButton(stringResource(if (copied) R.string.copied else R.string.share_copy), onClick = {
                        clipboard.setText(AnnotatedString(link))
                        copied = true
                    })
                    PrimaryButton(stringResource(R.string.share_send), onClick = {
                        val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, link)
                        context.startActivity(Intent.createChooser(send, null))
                    })
                }
            } else {
                PrimaryButton(stringResource(R.string.share_create), onClick = { onShare(true) })
            }
        },
        dismissButton = {
            Row {
                if (shared) QuietButton(stringResource(R.string.share_stop), onClick = { onShare(false) })
                QuietButton(stringResource(R.string.close), onClick = onDismiss)
            }
        },
    )
}

/** Only a chat without messages moves; it then starts in the chosen project's folder. */
@Composable
private fun MoveDialog(current: String, projects: List<ProjectDto>, onMove: (String) -> Unit, onDismiss: () -> Unit) {
    val colors = Bangent.colors
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.move_to_project), style = TextStyles.heading) },
        text = {
            if (projects.isEmpty()) {
                DotLattice(size = 20.dp, color = colors.ink2, label = stringResource(R.string.loading))
            } else {
                Column(Modifier.heightIn(max = 360.dp).verticalScroll(rememberScrollState())) {
                    projects.forEach { project ->
                        val chosen = project.id == current
                        Text(
                            project.name,
                            style = TextStyles.body,
                            color = colors.ink,
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 44.dp)
                                .background(if (chosen) colors.surface2 else colors.surface, Radius.sm)
                                .selectable(selected = chosen, role = Role.RadioButton) { if (!chosen) onMove(project.id) }
                                .padding(horizontal = 12.dp, vertical = 10.dp),
                        )
                    }
                }
            }
        },
        confirmButton = { QuietButton(stringResource(R.string.cancel), onClick = onDismiss) },
    )
}

@Composable
private fun ChatTopBar(
    state: ChatUiState,
    onBack: () -> Unit,
    onRename: () -> Unit,
    onCompact: () -> Unit,
    onFiles: () -> Unit,
    onShare: () -> Unit,
    onFork: () -> Unit,
    onClone: () -> Unit,
    onMove: (() -> Unit)?,
    onArchive: () -> Unit,
    onDelete: () -> Unit,
) {
    val colors = Bangent.colors
    var menu by remember { mutableStateOf(false) }
    Row(
        Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        IconAction(Icons.AutoMirrored.Outlined.ArrowBack, stringResource(R.string.back), onBack)
        Column(Modifier.weight(1f).padding(horizontal = 4.dp)) {
            Text(
                state.title.ifBlank { stringResource(R.string.new_chat) },
                style = TextStyles.heading,
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            val status = when {
                state.view.running -> stringResource(R.string.status_running)
                state.view.host.status == "starting" -> stringResource(R.string.status_starting)
                state.view.host.status == "exited" -> stringResource(R.string.status_exited)
                else -> state.project
            }
            if (status.isNotBlank()) {
                Text(status, style = TextStyles.caption, color = colors.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        IconAction(Icons.Outlined.FolderOpen, stringResource(R.string.open_files), onFiles)
        Box {
            IconAction(Icons.Outlined.MoreHoriz, stringResource(R.string.more), onClick = { menu = true })
            Menu(expanded = menu, onDismiss = { menu = false }) {
                MenuItem(stringResource(R.string.rename), onClick = { menu = false; onRename() })
                MenuItem(stringResource(R.string.share), onClick = { menu = false; onShare() })
                MenuItem(stringResource(R.string.fork), onClick = { menu = false; onFork() })
                MenuItem(stringResource(R.string.clone), onClick = { menu = false; onClone() })
                if (onMove != null) MenuItem(stringResource(R.string.move_to_project), onClick = { menu = false; onMove() })
                MenuItem(stringResource(R.string.compact), onClick = { menu = false; onCompact() })
                MenuItem(
                    stringResource(if (state.archived) R.string.restore else R.string.archive),
                    onClick = { menu = false; onArchive() },
                )
                MenuItem(stringResource(R.string.delete), danger = true, onClick = { menu = false; onDelete() })
            }
        }
    }
}

@Composable
private fun ArchivedSessionBanner(
    visible: Boolean,
    busy: Boolean,
    onRestore: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Bangent.colors
    Reveal(open = visible) {
        Column(modifier.fillMaxWidth().background(colors.surface2).testTag(CHAT_ARCHIVED_BANNER_TAG)) {
            Hairline()
            Row(
                Modifier
                    .fillMaxWidth()
                    .padding(start = 16.dp, end = 12.dp, top = 6.dp, bottom = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Icon(
                    Icons.Outlined.Archive,
                    contentDescription = null,
                    tint = colors.ink2,
                    modifier = Modifier.size(16.dp),
                )
                Text(
                    stringResource(R.string.archived_chat_banner),
                    style = TextStyles.caption,
                    color = colors.ink2,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                SecondaryButton(
                    text = stringResource(R.string.restore),
                    onClick = onRestore,
                    enabled = !busy,
                    busy = busy,
                    modifier = Modifier.testTag(CHAT_ARCHIVED_RESTORE_TAG),
                )
            }
            Hairline()
        }
    }
}

internal const val CHAT_ARCHIVED_BANNER_TAG = "chat_archived_banner"
internal const val CHAT_ARCHIVED_RESTORE_TAG = "chat_archived_restore"

@Composable
private fun Thread(
    state: ChatUiState,
    actions: ChatActions,
    scrollToBottomTrigger: Int,
    onPreviewImage: (UserImage) -> Unit,
    modifier: Modifier,
) {
    val colors = Bangent.colors
    val transcriptCache = remember { TranscriptCache() }
    val blocks = remember(state.view, state.base) { transcriptCache.blocks(state.view, state.base) }
    val listState = rememberLazyListState()
    val arrivals = remember { Arrivals() }
    val loaded = !state.loading && (blocks.isNotEmpty() || (state.error == null && state.loadError == null))
    remember(blocks, loaded) { arrivals.next(blocks.map { it.id }, loaded) }
    val last = blocks.lastOrNull()
    val tail = when (last) {
        is Block.Text -> last.text.length
        is Block.Bash -> last.output.length
        else -> 0
    }
    val end = state.base + state.view.messages.size
    val awaiting = state.view.awaitingResponse
    val bottomThresholdPx = with(LocalDensity.current) { 48.dp.roundToPx() }
    var scrollState by remember { mutableStateOf(ThreadScrollState()) }
    var jumpingToBottom by remember { mutableStateOf(false) }
    var lastHandledScrollTrigger by remember { mutableIntStateOf(scrollToBottomTrigger) }
    val coroutineScope = rememberCoroutineScope()

    val nestedScroll = remember(listState) {
        object : NestedScrollConnection {
            override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
                if (source == NestedScrollSource.UserInput) {
                    scrollState = onUserScrollDelta(scrollState, available.y, listState.canScrollBackward)
                }
                return Offset.Zero
            }
        }
    }

    ThreadViewportObserver(
        listState = listState,
        bottomThresholdPx = bottomThresholdPx,
        hasPositionedInitial = scrollState.hasPositionedInitial,
        jumpingToBottom = jumpingToBottom,
        onMetrics = { previous, current ->
            scrollState = onViewportChanged(
                state = scrollState,
                previous = previous,
                current = current,
                thresholdPx = bottomThresholdPx,
                jumpingToBottom = false,
            )
        },
    )

    LaunchedEffect(end, awaiting, tail, blocks.size, scrollToBottomTrigger) {
        val submitted = scrollToBottomTrigger != lastHandledScrollTrigger
        if (submitted) {
            lastHandledScrollTrigger = scrollToBottomTrigger
            scrollState = onPromptSubmitted(scrollState)
        }
        val count = blocks.size + if (awaiting) 1 else 0
        if (count == 0) return@LaunchedEffect
        if (!scrollState.hasPositionedInitial) {
            jumpingToBottom = true
            try {
                listState.scrollToItem(count - 1, Int.MAX_VALUE / 2)
            } finally {
                jumpingToBottom = false
            }
            scrollState = scrollState.copy(hasPositionedInitial = true, pinnedToBottom = true)
        } else if (submitted || shouldAutoFollow(scrollState, listState.isScrollInProgress)) {
            jumpingToBottom = true
            try {
                listState.scrollToItem(count - 1, Int.MAX_VALUE / 2)
            } finally {
                jumpingToBottom = false
            }
        }
    }

    val showScrollToBottom by remember(listState, bottomThresholdPx) {
        derivedStateOf {
            shouldShowScrollToBottom(scrollState, listState.viewportMetrics(), bottomThresholdPx)
        }
    }

    when {
        blocks.isEmpty() && state.loading -> Box(modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
            DotLattice(size = 24.dp, color = colors.ink2, label = stringResource(R.string.working))
        }

        blocks.isEmpty() && state.loadError != null -> Box(
            modifier.fillMaxWidth().padding(horizontal = 24.dp),
            contentAlignment = Alignment.Center,
        ) {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                InlineError(state.loadError)
                SecondaryButton(
                    text = stringResource(R.string.retry),
                    onClick = actions::retry,
                )
            }
        }

        blocks.isEmpty() && !state.view.awaitingResponse -> Box(
            modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 16.dp),
            contentAlignment = Alignment.BottomStart,
        ) {
            Text(stringResource(R.string.chat_empty_title), style = TextStyles.heading, color = colors.ink2)
        }

        else -> Box(modifier.fillMaxWidth()) {
            LazyColumn(
                state = listState,
                modifier = Modifier.fillMaxSize().nestedScroll(nestedScroll),
                contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 16.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                items(blocks, key = { it.id }, contentType = { it::class }) { block ->
                    Box(Modifier.animateItem(fadeInSpec = Motion.base(), placementSpec = null, fadeOutSpec = null).rise { arrivals.take(block.id) }) {
                        TranscriptBlock(
                            block = block,
                            pending = state.view.running && block === last,
                            traceEpoch = state.traceEpoch,
                            actions = actions,
                            onPreviewImage = onPreviewImage,
                        )
                    }
                }
                if (state.view.awaitingResponse) {
                    item(key = "awaiting") {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            modifier = Modifier.animateItem(fadeInSpec = Motion.base(), placementSpec = null, fadeOutSpec = null).heightIn(min = 40.dp),
                        ) {
                            DotLattice(size = 14.dp, color = colors.ink2, label = null)
                            Text(stringResource(R.string.awaiting_response), style = TextStyles.caption, color = colors.ink2)
                        }
                    }
                }
            }

            ScrollToBottomPill(
                visible = showScrollToBottom,
                streaming = state.view.running || state.view.awaitingResponse,
                onClick = {
                    val target = (blocks.size + if (awaiting) 1 else 0) - 1
                    if (target >= 0) {
                        coroutineScope.launch {
                            jumpingToBottom = true
                            scrollState = scrollState.copy(pinnedToBottom = true)
                            try {
                                jumpPreScrollIndex(listState.firstVisibleItemIndex, target)?.let {
                                    listState.scrollToItem(it)
                                }
                                listState.animateScrollToItem(target)
                                val info = listState.layoutInfo
                                val lastItem = info.visibleItemsInfo.lastOrNull { it.index == target }
                                if (lastItem != null) {
                                    val viewportEnd = info.viewportEndOffset - info.afterContentPadding
                                    val remaining = (lastItem.offset + lastItem.size - viewportEnd).coerceAtLeast(0)
                                    if (remaining > 0) {
                                        listState.animateScrollBy(remaining.toFloat(), Motion.spatial())
                                    }
                                } else if (listState.canScrollForward) {
                                    listState.scrollToItem(target, Int.MAX_VALUE / 2)
                                }
                            } finally {
                                jumpingToBottom = false
                            }
                        }
                    }
                },
                modifier = Modifier
                    .align(Alignment.BottomEnd)
                    .padding(end = 16.dp, bottom = 12.dp),
            )
        }
    }
}

@Composable
private fun ThreadViewportObserver(
    listState: LazyListState,
    bottomThresholdPx: Int,
    hasPositionedInitial: Boolean,
    jumpingToBottom: Boolean,
    onMetrics: (previous: ViewportMetrics?, current: ViewportMetrics) -> Unit,
) {
    val metrics by remember(listState) {
        derivedStateOf { listState.viewportMetrics() }
    }
    var previous by remember(listState) { mutableStateOf<ViewportMetrics?>(null) }

    LaunchedEffect(metrics, hasPositionedInitial, jumpingToBottom, bottomThresholdPx) {
        if (!hasPositionedInitial || jumpingToBottom) {
            if (hasPositionedInitial && metrics.totalItemsCount > 0) {
                previous = metrics
            }
            return@LaunchedEffect
        }
        onMetrics(previous, metrics)
        if (metrics.totalItemsCount > 0) {
            previous = metrics
        }
    }
}

private fun LazyListState.viewportMetrics(): ViewportMetrics {
    val info = layoutInfo
    val lastVisible = info.visibleItemsInfo.lastOrNull()
    val viewportEnd = info.viewportEndOffset - info.afterContentPadding
    val distanceToBottom = if (lastVisible == null) {
        0
    } else {
        (lastVisible.offset + lastVisible.size - viewportEnd).coerceAtLeast(0)
    }
    return ViewportMetrics(
        totalItemsCount = info.totalItemsCount,
        firstVisibleIndex = firstVisibleItemIndex,
        firstVisibleOffset = firstVisibleItemScrollOffset,
        lastVisibleIndex = lastVisible?.index,
        distanceToBottomPx = distanceToBottom,
        canScrollForward = canScrollForward,
        canScrollBackward = canScrollBackward,
        isScrollInProgress = isScrollInProgress,
    )
}

@Composable
private fun ScrollToBottomPill(
    visible: Boolean,
    streaming: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Bangent.colors
    val label = stringResource(R.string.reading_scroll_to_bottom)
    val liveLabel = stringResource(R.string.reading_streaming_live)
    Box(modifier) {
        AnimatedVisibility(
            visible = visible,
            enter = scaleIn(Motion.spatial(0.005f), initialScale = 0.82f) +
                slideInVertically(Motion.spatial(IntOffset.VisibilityThreshold)) { it / 3 } +
                fadeIn(Motion.base()),
            exit = scaleOut(Motion.fast(), targetScale = 0.85f) +
                slideOutVertically(Motion.fast()) { it / 3 } +
                fadeOut(Motion.fast()),
        ) {
            val source = remember { MutableInteractionSource() }
            Row(
                Modifier
                    .heightIn(min = 44.dp)
                    .widthIn(min = 44.dp)
                    .semantics(mergeDescendants = true) {
                        contentDescription = label
                        if (streaming) stateDescription = liveLabel
                    }
                    .clickable(
                        interactionSource = source,
                        indication = null,
                        role = Role.Button,
                        onClick = onClick,
                    )
                    .pressScale(source)
                    .clip(CircleShape)
                    .background(colors.surface)
                    .border(1.dp, colors.hairline, CircleShape)
                    .indication(source, ripple(color = colors.ink))
                    .padding(horizontal = if (streaming) 12.dp else 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.Center,
            ) {
                AnimatedVisibility(
                    visible = streaming,
                    enter = expandHorizontally(Motion.size(IntSize.VisibilityThreshold)) + fadeIn(Motion.base()),
                    exit = shrinkHorizontally(Motion.size(IntSize.VisibilityThreshold)) + fadeOut(Motion.fast()),
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        DotLattice(size = 12.dp, color = colors.ink2, label = null)
                        Spacer(Modifier.width(6.dp))
                    }
                }
                Icon(
                    imageVector = Icons.Outlined.KeyboardArrowDown,
                    contentDescription = null,
                    tint = colors.ink,
                    modifier = Modifier.size(20.dp),
                )
            }
        }
    }
}

/** Live conditions of the run, said in one quiet line each rather than as coloured cards. */
@Composable
private fun StatusLines(state: ChatUiState) {
    val colors = Bangent.colors
    state.view.retry?.let { retry ->
        StatusLine(stringResource(R.string.retrying, retry.attempt, retry.maxAttempts), retry.errorMessage, colors.ember, live = true)
    }
    if (state.view.compacting != null) {
        StatusLine(stringResource(R.string.compacting), null, colors.ink2, live = true)
    }
    if (state.view.host.status == "exited") {
        StatusLine(stringResource(R.string.stopped_hint), state.view.host.error, colors.ink2, live = false)
    }
    if (state.draftSaveFailed) {
        StatusLine(stringResource(R.string.draft_save_failed), null, colors.ember, live = false)
    }
    state.view.notices.lastOrNull()?.let { notice ->
        StatusLine(notice.message, null, if (notice.kind == "error") colors.bad else colors.ink2, live = false)
    }
}

@Composable
private fun StatusLine(title: String, detail: String?, color: Color, live: Boolean) {
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 4.dp),
        verticalAlignment = Alignment.Top,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (live) DotLattice(size = 14.dp, color = color, label = null, modifier = Modifier.padding(top = 3.dp))
        Column(Modifier.weight(1f)) {
            Text(title, style = TextStyles.caption, color = color, maxLines = 2, overflow = TextOverflow.Ellipsis)
            if (!detail.isNullOrBlank()) {
                Text(detail, style = TextStyles.caption, color = Bangent.colors.ink2, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

/** What Pi is asking, inline above the composer, one question at a time: the trust prompt first, then dialogs. */
@Composable
private fun Ask(state: ChatUiState, actions: ChatActions) {
    val trust = state.trust
    val dialog = state.view.dialogs.firstOrNull()
    val forkPoints = state.forkPoints
    when {
        trust != null -> AskFrame(
            title = stringResource(R.string.trust_title),
            body = stringResource(R.string.trust_body, trust.cwd),
        ) {
            PrimaryButton(stringResource(R.string.trust_once), onClick = { actions.trust("trust") })
            SecondaryButton(stringResource(R.string.trust_parent), onClick = { actions.trust("trust-parent") })
            QuietButton(stringResource(R.string.trust_distrust), onClick = { actions.trust("distrust") })
        }

        dialog != null -> DialogAsk(dialog, actions)

        forkPoints != null -> AskFrame(
            title = stringResource(R.string.fork_question),
            body = null,
            content = {
                Options(forkPoints.map { it.entryId to it.text.lineSequence().firstOrNull().orEmpty().take(120) }) { actions.chooseFork(it) }
            },
        ) { QuietButton(stringResource(R.string.cancel), onClick = { actions.chooseFork(null) }) }
    }
}

/** A short list of choices inside an ask, each a full-width touch target. */
@Composable
private fun Options(options: List<Pair<String, String>>, onChoose: (String) -> Unit) {
    val colors = Bangent.colors
    Column(
        Modifier.heightIn(max = 280.dp).verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        options.forEach { (value, label) ->
            Text(
                label,
                style = TextStyles.body,
                color = colors.ink,
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 44.dp)
                    .background(colors.surface2, Radius.sm)
                    .clickable(role = Role.Button) { onChoose(value) }
                    .padding(horizontal = 12.dp, vertical = 10.dp),
            )
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun AskFrame(title: String, body: String?, content: @Composable () -> Unit = {}, actions: @Composable () -> Unit) {
    val colors = Bangent.colors
    Column(
        Modifier
            .fillMaxWidth()
            .background(colors.surface, Radius.lg)
            .border(1.dp, colors.hairline, Radius.lg)
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(title, style = TextStyles.heading, color = colors.ink)
            if (!body.isNullOrBlank()) Text(body, style = TextStyles.caption, color = colors.ink2)
        }
        content()
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) { actions() }
    }
}

@Composable
private fun DialogAsk(dialog: JsonObject, actions: ChatActions) {
    val colors = Bangent.colors
    val id = dialog.string("id").orEmpty()
    val method = dialog.string("method") ?: "confirm"
    val title = dialog.string("title") ?: stringResource(R.string.dialog_select)
    var text by rememberSaveable(id) { mutableStateOf(dialog.string("prefill") ?: "") }
    val cancel = @Composable { QuietButton(stringResource(R.string.cancel), onClick = { actions.cancelDialog(id) }) }
    when (method) {
        "select" -> AskFrame(
            title = title,
            body = dialog.string("message"),
            content = { Options(dialog.stringList("options").map { it to it }) { actions.answerValue(id, it) } },
        ) { cancel() }

        "input", "editor" -> AskFrame(
            title = title,
            body = dialog.string("message"),
            content = {
                Field(
                    value = text,
                    onValueChange = { text = it },
                    label = null,
                    placeholder = dialog.string("placeholder"),
                    singleLine = method == "input",
                    minLines = if (method == "editor") 4 else 1,
                )
            },
        ) {
            PrimaryButton(stringResource(R.string.dialog_submit), enabled = method == "editor" || text.isNotBlank(), onClick = { actions.answerValue(id, text) })
            cancel()
        }

        "confirm" -> AskFrame(title = title, body = dialog.string("message")) {
            PrimaryButton(stringResource(R.string.dialog_submit), onClick = { actions.answerConfirmed(id, true) })
            cancel()
        }

        else -> AskFrame(title = title, body = dialog.string("message")) {
            QuietButton(stringResource(R.string.close), onClick = { actions.cancelDialog(id) })
        }
    }
}

@Composable
private fun UsageDialog(state: ChatUiState, onDismiss: () -> Unit) {
    dev.bangent.app.ui.usage.SessionUsageDialog(state = state, onDismiss = onDismiss)
}

/** A row that arrived while the chat was open rises the last few dp into place. */
@Composable
private fun Modifier.rise(arriving: () -> Boolean): Modifier {
    val shouldRise = remember { arriving() }
    if (!shouldRise) return this
    val distance = with(LocalDensity.current) { 16.dp.toPx() }
    val offset = remember { Animatable(distance) }
    LaunchedEffect(offset) { offset.animateTo(0f, Motion.spatial()) }
    return graphicsLayer { translationY = offset.value }
}
