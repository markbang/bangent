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
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.expandVertically
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.animateScrollBy
import androidx.compose.foundation.indication
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.key
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.hideFromAccessibility
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.input.ImeAction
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
import androidx.compose.foundation.lazy.LazyItemScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Archive
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.FolderOpen
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material.icons.outlined.KeyboardArrowUp
import androidx.compose.material.icons.outlined.MoreHoriz
import androidx.compose.material.icons.outlined.Search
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
import androidx.lifecycle.compose.currentStateAsState
import dev.bangent.app.R
import dev.bangent.app.data.Block
import dev.bangent.app.data.BuiltinCommand
import dev.bangent.app.data.MAX_ATTACHMENTS
import dev.bangent.app.data.HistoryProblem
import dev.bangent.app.data.HistorySearchState
import dev.bangent.app.data.HistorySelection
import dev.bangent.app.data.MarkdownDelivery
import dev.bangent.app.data.MarkdownExportLabels
import dev.bangent.app.data.SearchPhase
import dev.bangent.app.data.SessionHistorySearch
import dev.bangent.app.data.PickedFile
import dev.bangent.app.data.ProjectDto
import dev.bangent.app.data.ReadingPosition
import dev.bangent.app.data.Transcript
import dev.bangent.app.data.TranscriptCache
import dev.bangent.app.data.ViewDto
import dev.bangent.app.data.UserImage
import dev.bangent.app.data.hasClipboardImage
import dev.bangent.app.data.inspectPickedFile
import dev.bangent.app.data.readClipboardImages
import dev.bangent.app.data.string
import dev.bangent.app.data.stringList
import dev.bangent.app.ui.components.DotLattice
import dev.bangent.app.ui.components.FileLinks
import dev.bangent.app.ui.components.InlineError
import dev.bangent.app.ui.components.LocalFileLinks
import dev.bangent.app.ui.components.LocalOpenChat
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
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import java.text.NumberFormat

@Composable
fun ChatScreen(
    viewModel: ChatViewModel,
    onBack: () -> Unit,
    onOpen: (String) -> Unit,
    onFiles: (String?) -> Unit,
    onResultVisible: (String) -> Unit = {},
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    ChatScreen(state = state, actions = viewModel, onBack = onBack, onOpen = onOpen, onFiles = onFiles, model = viewModel, onResultVisible = onResultVisible)
}

@Composable
internal fun ChatScreen(
    state: ChatUiState,
    actions: ChatActions,
    onBack: () -> Unit,
    onOpen: (String) -> Unit,
    onFiles: (String?) -> Unit,
    hasClipboardImageOverride: Boolean? = null,
    onPasteClipboardImageOverride: (() -> Unit)? = null,
    model: ChatViewModel? = null,
    history: SessionHistorySearch? = model?.historySearch,
    onResultVisible: (String) -> Unit = {},
) {
    val snackbar = remember { SnackbarHostState() }
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val scope = rememberCoroutineScope()
    val clipboardUnreadable = stringResource(R.string.attachment_clipboard_unreadable)
    val export = rememberHistoryExport(model, markdownExportLabels())
    val focus = LocalFocusManager.current
    val keyboard = LocalSoftwareKeyboardController.current
    val transcriptCache = remember { TranscriptCache() }
    val window = state.readingWindow
    // One stretch of transcript: a restored window alone until it reaches the tail, then the window and the tail as one.
    val blocks = remember(state.view, state.base, window, state.windowApart) {
        when {
            window == null -> transcriptCache.blocks(state.view, state.base)
            state.windowApart -> Transcript.blocks(ViewDto(messages = window.messages), window.base)
            else -> transcriptCache.blocks(state.view.copy(messages = window.messages.take((state.base - window.base).toInt()) + state.view.messages), window.base)
        }
    }
    val readingVisit = remember(model, state.readingGeneration) { ReadingVisit() }
    val currentReadingVisit by rememberUpdatedState(readingVisit)
    val active = lifecycleOwner.lifecycle.currentStateAsState().value.isAtLeast(Lifecycle.State.RESUMED)
    var renaming by rememberSaveable { mutableStateOf(false) }
    var usage by rememberSaveable { mutableStateOf(false) }
    var modelPicker by rememberSaveable { mutableStateOf(false) }
    var sharing by rememberSaveable { mutableStateOf(false) }
    var moving by rememberSaveable { mutableStateOf(false) }
    var searchOpen by remember(history) { mutableStateOf(false) }
    val searchState = history?.state?.collectAsStateWithLifecycle()?.value ?: HistorySearchState()
    val location = (searchState.selection as? HistorySelection.Located)?.location.takeIf { searchOpen }
    val locating = searchState.selection is HistorySelection.Loading
    var previewImage by remember { mutableStateOf<UserImage?>(null) }
    var previewAttachment by remember { mutableStateOf<PickedFile?>(null) }
    var submission by remember(readingVisit) { mutableIntStateOf(0) }
    var jumpToBottom by remember(readingVisit) { mutableStateOf<(() -> Unit)?>(null) }
    var clipboardHasImage by remember(context) { mutableStateOf(hasClipboardImage(context)) }

    fun closeSearch() {
        if (searchOpen) {
            focus.clearFocus()
            keyboard?.hide()
        }
        searchOpen = false
        history?.cancel()
    }

    fun leaveChat() {
        currentReadingVisit.pause()
        closeSearch()
        model?.cancelEarlier()
        export.cancel()
    }

    fun back() {
        when {
            location != null || locating -> history?.leaveLocation()
            searchOpen -> closeSearch()
            export.running -> export.cancel()
            else -> { leaveChat(); onBack() }
        }
    }

    BackHandler(enabled = searchOpen || export.running) { back() }

    LaunchedEffect(readingVisit, state.loaded, searchOpen, active) {
        if (!searchOpen && active && (model == null || state.loaded)) {
            readingVisit.resolve { model?.restoreReading(state.readingGeneration) }
        }
    }

    fun stepSearch(forward: Boolean) {
        if (searchState.hits.isEmpty()) return
        val selected = searchState.selectedHitIndex()
        val index = if (selected < 0) {
            if (forward) 0 else searchState.hits.lastIndex
        } else (selected + if (forward) 1 else -1).mod(searchState.hits.size)
        focus.clearFocus()
        keyboard?.hide()
        history?.select(searchState.hits[index])
    }

    DisposableEffect(history, lifecycleOwner, export) {
        val observer = LifecycleEventObserver { _, event -> if (event == Lifecycle.Event.ON_PAUSE) leaveChat() }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(observer)
            history?.cancel()
            model?.cancelEarlier()
            export.cancel()
        }
    }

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

    val pickerContext = context.applicationContext
    val pick = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        model?.addPickedAttachments(uris.size) { index -> inspectPickedFile(pickerContext, uris[index], index + 1) }
    }
    val pickPhotos = rememberLauncherForActivityResult(
        ActivityResultContracts.PickMultipleVisualMedia(MAX_ATTACHMENTS),
    ) { uris ->
        model?.addPickedAttachments(uris.size) { index -> inspectPickedFile(pickerContext, uris[index], index + 1) }
    }

    LaunchedEffect(state.opened) {
        val id = state.opened ?: return@LaunchedEffect
        leaveChat()
        actions.consumeOpened()
        onOpen(id)
    }

    LaunchedEffect(state.error) {
        val message = state.error ?: return@LaunchedEffect
        snackbar.showSnackbar(message)
        actions.dismissError()
    }
    LaunchedEffect(state.deleted) {
        if (state.deleted) { leaveChat(); onBack() }
    }
    LaunchedEffect(state.view.running) {
        if (!state.view.running) actions.loadStats(quiet = true)
    }

    Box(Modifier.fillMaxSize().background(Bangent.colors.paper)) {
        Column(Modifier.fillMaxSize().statusBarsPadding()) {
            ChatTopBar(
                state = state,
                onBack = ::back,
                onJumpToBottom = if (location == null) jumpToBottom else null,
                onSearch = {
                    if (searchOpen) {
                        closeSearch()
                    } else {
                        readingVisit.pause()
                        searchOpen = true
                    }
                },
                onRename = { renaming = true },
                onCompact = actions::compact,
                onFiles = { leaveChat(); onFiles(null) },
                onShare = { sharing = true },
                onCopyMarkdown = { export.start(MarkdownDelivery.Clipboard) },
                onShareMarkdown = { export.start(MarkdownDelivery.ShareFile) },
                onFork = { actions.runCommand(BuiltinCommand.Fork) },
                onClone = { actions.runCommand(BuiltinCommand.Clone) },
                onMove = if (state.hasMessages) null else ({
                    moving = true
                    actions.loadProjects()
                }),
                onArchive = { actions.archive(!state.archived) },
                onDelete = actions::delete,
            )
            ChatSearchBar(
                open = searchOpen,
                state = searchState,
                onQueryChange = { history?.changeQuery(it) },
                onPrevious = { stepSearch(forward = false) },
                onNext = { stepSearch(forward = true) },
                onClose = ::closeSearch,
                onContinue = { history?.continueSearch() },
                onRetry = {
                    val failed = searchState.selection as? HistorySelection.Failed
                    if (failed == null) history?.retry() else history?.select(failed.hit)
                },
                onReturn = { history?.leaveLocation() },
            )
            HistoryExportStatus(export)
            ReconnectingBanner(visible = state.reconnecting)
            ArchivedSessionBanner(
                visible = state.archived,
                busy = state.archiving,
                onRestore = { actions.archive(false) },
            )
            val fileLinks = remember(state.cwd, state.files, actions, onFiles, history, export) {
                FileLinks(state.cwd, state.files, actions::askFile) { leaveChat(); onFiles(it) }
            }
            Box(Modifier.weight(1f).fillMaxWidth()) {
                CompositionLocalProvider(
                    LocalFileLinks provides fileLinks,
                    LocalOpenChat provides { id -> leaveChat(); onOpen(id) },
                ) {
                    key(readingVisit) {
                        Thread(
                            state = state,
                            blocks = blocks,
                            actions = actions,
                            submission = submission,
                            covered = location != null,
                            readingPaused = searchOpen || !active,
                            readingVisit = readingVisit,
                            onJumpChange = { jumpToBottom = it },
                            onResultVisible = onResultVisible,
                            onSaveReading = {
                                if (!searchOpen && lifecycleOwner.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) {
                                    model?.saveReading(state.readingGeneration, it)
                                }
                            },
                            onPreviewImage = { previewImage = it },
                            modifier = Modifier.fillMaxSize().then(
                                if (location != null) Modifier.clearAndSetSemantics { hideFromAccessibility() } else Modifier,
                            ),
                        )
                    }
                }
                if (location != null) key(location.anchor, location.hit) {
                    HistoryLocation(location, actions) { previewImage = it }
                }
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
                    addingAttachments = state.addingAttachments,
                    attachmentMessages = state.attachmentMessages,
                    onCancelAttachmentPick = actions::cancelAttachmentPick,
                    onDismissAttachmentMessages = actions::dismissAttachmentMessages,
                    running = state.view.running,
                    sending = state.sending,
                    model = selected?.name ?: state.modelName,
                    thinkingLevel = state.thinkingLevel,
                    contextPercent = state.stats?.contextUsage?.takeIf { it.contextWindow > 0 }?.percent?.toInt(),
                    commands = state.choices?.commands.orEmpty(),
                    mentionFiles = state.mentionFiles,
                    onDraftChange = actions::onDraftChange,
                    onSend = { behavior ->
                        closeSearch()
                        readingVisit.interrupt()
                        submission++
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
private fun ChatDetailsDialog(title: String, project: String, onDismiss: () -> Unit) {
    val colors = Bangent.colors
    AlertDialog(
        onDismissRequest = onDismiss,
        shape = Radius.lg,
        containerColor = colors.surface,
        title = { Text(stringResource(R.string.chat_details), style = TextStyles.heading, color = colors.ink) },
        text = {
            Column(
                Modifier.fillMaxWidth().verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                Column {
                    Text(stringResource(R.string.chat_title), style = TextStyles.caption, color = colors.ink2)
                    Text(title, style = TextStyles.body, color = colors.ink)
                }
                Column {
                    Text(stringResource(R.string.chat_project), style = TextStyles.caption, color = colors.ink2)
                    val name = when {
                        project == "." -> stringResource(R.string.workspace_root)
                        project.isBlank() -> stringResource(R.string.chat_project_unavailable)
                        else -> project
                    }
                    Text(name, style = TextStyles.body, color = colors.ink)
                }
            }
        },
        confirmButton = { QuietButton(stringResource(R.string.close), onClick = onDismiss) },
    )
}

@Composable
private fun ChatTopBar(
    state: ChatUiState,
    onBack: () -> Unit,
    onJumpToBottom: (() -> Unit)?,
    onSearch: () -> Unit,
    onRename: () -> Unit,
    onCompact: () -> Unit,
    onFiles: () -> Unit,
    onShare: () -> Unit,
    onCopyMarkdown: () -> Unit,
    onShareMarkdown: () -> Unit,
    onFork: () -> Unit,
    onClone: () -> Unit,
    onMove: (() -> Unit)?,
    onArchive: () -> Unit,
    onDelete: () -> Unit,
) {
    val colors = Bangent.colors
    val title = state.title.ifBlank { stringResource(R.string.new_chat) }
    val titlePress = remember { MutableInteractionSource() }
    var details by remember { mutableStateOf(false) }
    var menu by remember { mutableStateOf(false) }
    Row(
        Modifier.fillMaxWidth().heightIn(min = 56.dp).clipToBounds().padding(horizontal = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        IconAction(Icons.AutoMirrored.Outlined.ArrowBack, stringResource(R.string.back), onBack)
        Column(
            Modifier
                .weight(1f)
                .heightIn(min = 44.dp)
                .clickable(titlePress, indication = null, onClickLabel = stringResource(R.string.view_chat_details), role = Role.Button) {
                    details = true
                }
                .pressScale(titlePress)
                .clip(Radius.sm)
                .indication(titlePress, ripple(color = colors.ink))
                .padding(horizontal = 4.dp),
            verticalArrangement = Arrangement.Center,
        ) {
            Text(
                title,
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
        ScrollToBottomPill(
            streaming = state.view.running || state.view.awaitingResponse,
            onClick = onJumpToBottom,
        )
        IconAction(
            icon = Icons.Outlined.Search,
            label = stringResource(R.string.search_in_chat),
            onClick = onSearch,
            modifier = Modifier.testTag(CHAT_SEARCH_OPEN_TAG),
        )
        IconAction(Icons.Outlined.FolderOpen, stringResource(R.string.open_files), onFiles)
        Box {
            IconAction(Icons.Outlined.MoreHoriz, stringResource(R.string.more), onClick = { menu = true })
            Menu(expanded = menu, onDismiss = { menu = false }) {
                MenuItem(stringResource(R.string.chat_details), onClick = { menu = false; details = true })
                MenuItem(stringResource(R.string.rename), onClick = { menu = false; onRename() })
                MenuItem(stringResource(R.string.share), onClick = { menu = false; onShare() })
                MenuItem(stringResource(R.string.copy_markdown), onClick = { menu = false; onCopyMarkdown() })
                MenuItem(stringResource(R.string.share_markdown), onClick = { menu = false; onShareMarkdown() })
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
    if (details) {
        ChatDetailsDialog(title, state.project, onDismiss = { details = false })
    }
}

@Composable
private fun ChatSearchBar(
    open: Boolean,
    state: HistorySearchState,
    onQueryChange: (String) -> Unit,
    onPrevious: () -> Unit,
    onNext: () -> Unit,
    onClose: () -> Unit,
    onContinue: () -> Unit,
    onRetry: () -> Unit,
    onReturn: () -> Unit,
) {
    val colors = Bangent.colors
    val hasMatches = state.hits.isNotEmpty()
    val query = state.query
    val index = state.selectedHitIndex()
    val focusRequester = remember { FocusRequester() }
    val placeholder = stringResource(R.string.search_in_chat_placeholder)

    LaunchedEffect(open) {
        if (open) {
            runCatching { focusRequester.requestFocus() }
        }
    }

    AnimatedVisibility(
        visible = open,
        enter = expandVertically(Motion.size(IntSize.VisibilityThreshold)) +
            slideInVertically(Motion.spatial(IntOffset.VisibilityThreshold)) { -it / 4 } +
            fadeIn(Motion.base()),
        exit = shrinkVertically(Motion.size(IntSize.VisibilityThreshold)) +
            slideOutVertically(Motion.fast()) { -it / 4 } +
            fadeOut(Motion.fast()),
    ) {
        Column(
            Modifier
                .fillMaxWidth()
                .background(colors.surface)
                .testTag(CHAT_SEARCH_BAR_TAG),
        ) {
            Hairline()
            Row(
                Modifier
                    .fillMaxWidth()
                    .padding(start = 12.dp, end = 4.dp, top = 6.dp, bottom = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                val interaction = remember { MutableInteractionSource() }
                val focused by interaction.collectIsFocusedAsState()
                val edge = if (focused) colors.ink else colors.fieldEdge
                BasicTextField(
                    value = query,
                    onValueChange = onQueryChange,
                    singleLine = true,
                    textStyle = TextStyles.body.copy(color = colors.ink),
                    cursorBrush = SolidColor(colors.ink),
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                    keyboardActions = KeyboardActions(onSearch = { if (hasMatches) onNext() }),
                    interactionSource = interaction,
                    modifier = Modifier
                        .weight(1f)
                        .heightIn(min = 44.dp)
                        .focusRequester(focusRequester)
                        .testTag(CHAT_SEARCH_INPUT_TAG)
                        .semantics { contentDescription = placeholder },
                    decorationBox = { inner ->
                        Row(
                            Modifier
                                .fillMaxWidth()
                                .heightIn(min = 44.dp)
                                .background(colors.paper, Radius.sm)
                                .border(1.dp, edge, Radius.sm)
                                .padding(horizontal = 10.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Icon(
                                imageVector = Icons.Outlined.Search,
                                contentDescription = null,
                                tint = colors.ink2,
                                modifier = Modifier.size(16.dp),
                            )
                            Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                                if (query.isEmpty()) {
                                    Text(
                                        text = placeholder,
                                        style = TextStyles.body,
                                        color = colors.ink2,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                                inner()
                            }
                        }
                    },
                )
                Text(
                    text = if (index < 0) state.hits.size.takeIf { it > 0 }?.toString().orEmpty() else "${index + 1} / ${state.hits.size}",
                    style = TextStyles.mono,
                    color = colors.ink2,
                    maxLines = 1,
                    modifier = Modifier
                        .padding(horizontal = 6.dp)
                        .testTag(CHAT_SEARCH_COUNTER_TAG),
                )
                IconAction(
                    icon = Icons.Outlined.KeyboardArrowUp,
                    label = stringResource(R.string.search_previous_match),
                    onClick = onPrevious,
                    enabled = hasMatches,
                    modifier = Modifier.testTag(CHAT_SEARCH_PREV_TAG),
                )
                IconAction(
                    icon = Icons.Outlined.KeyboardArrowDown,
                    label = stringResource(R.string.search_next_match),
                    onClick = onNext,
                    enabled = hasMatches,
                    modifier = Modifier.testTag(CHAT_SEARCH_NEXT_TAG),
                )
                IconAction(
                    icon = Icons.Outlined.Close,
                    label = stringResource(R.string.search_close),
                    onClick = onClose,
                    modifier = Modifier.testTag(CHAT_SEARCH_CLOSE_TAG),
                )
            }
            HistorySearchStatus(state, onContinue, onRetry, onReturn)
            Hairline()
        }
    }
}

@Composable
private fun markdownExportLabels(): MarkdownExportLabels {
    val untitled = stringResource(R.string.markdown_export_untitled)
    val you = stringResource(R.string.markdown_export_you)
    val assistant = stringResource(R.string.markdown_export_assistant)
    val tools = stringResource(R.string.markdown_export_tools)
    val command = stringResource(R.string.markdown_export_command)
    val statusDone = stringResource(R.string.trace_status_done)
    val statusFailed = stringResource(R.string.trace_status_failed)
    val statusRunning = stringResource(R.string.trace_status_running)
    val imagesOne = stringResource(R.string.markdown_export_images_one)
    val cancelled = stringResource(R.string.transcript_cancelled)
    val summaryCompacted = stringResource(R.string.transcript_compacted)
    val summaryBranch = stringResource(R.string.transcript_branch)
    val noteStopped = stringResource(R.string.transcript_stopped)
    val noteError = stringResource(R.string.transcript_error)
    val configuration = LocalConfiguration.current
    val resources = LocalContext.current.resources
    return remember(
        untitled,
        you,
        assistant,
        tools,
        command,
        statusDone,
        statusFailed,
        statusRunning,
        imagesOne,
        cancelled,
        summaryCompacted,
        summaryBranch,
        noteStopped,
        noteError,
        configuration,
    ) {
        MarkdownExportLabels(
            untitled = untitled,
            you = you,
            assistant = assistant,
            tools = tools,
            command = command,
            statusDone = statusDone,
            statusFailed = statusFailed,
            statusRunning = statusRunning,
            imagesOne = imagesOne,
            imagesMany = { count -> resources.getString(R.string.markdown_export_images_many, count) },
            cancelled = cancelled,
            exitCode = { code -> resources.getString(R.string.transcript_exit, code) },
            summaryCompacted = summaryCompacted,
            summaryBranch = summaryBranch,
            noteStopped = noteStopped,
            noteError = noteError,
        )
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
internal const val CHAT_THREAD_TAG = "chat_thread"
internal const val CHAT_SEARCH_OPEN_TAG = "chat_search_open"
internal const val CHAT_SEARCH_BAR_TAG = "chat_search_bar"
internal const val CHAT_SEARCH_INPUT_TAG = "chat_search_input"
internal const val CHAT_SEARCH_COUNTER_TAG = "chat_search_counter"
internal const val CHAT_SEARCH_PREV_TAG = "chat_search_prev"
internal const val CHAT_SEARCH_NEXT_TAG = "chat_search_next"
internal const val CHAT_SEARCH_CLOSE_TAG = "chat_search_close"

@Composable
private fun Thread(
    state: ChatUiState,
    blocks: List<Block>,
    actions: ChatActions,
    submission: Int,
    covered: Boolean,
    readingPaused: Boolean,
    readingVisit: ReadingVisit,
    onJumpChange: ((() -> Unit)?) -> Unit,
    onResultVisible: (String) -> Unit,
    onSaveReading: (ReadingPosition?) -> Unit,
    onPreviewImage: (UserImage) -> Unit,
    modifier: Modifier,
) {
    val colors = Bangent.colors
    val listState = rememberLazyListState()
    val arrivals = remember { Arrivals() }
    val loaded = !state.loading && (blocks.isNotEmpty() || (state.error == null && state.loadError == null))
    val rows = blocks
    remember(rows, loaded) { arrivals.next(rows.map { it.id }, loaded) }
    val hasEarlier = state.earlierBefore != null
    val apart = state.windowApart
    val last = rows.lastOrNull()
    val tail = when (last) {
        is Block.Text -> last.text.length
        is Block.Bash -> last.output.length
        else -> 0
    }
    val end = state.base + state.view.messages.size
    val awaiting = state.view.awaitingResponse && !apart
    val density = LocalDensity.current
    val bottomPadding = 16.dp
    val count = rows.size + (if (awaiting) 1 else 0) + (if (hasEarlier) 1 else 0) + (if (apart) 1 else 0)
    fun rowIndex(block: String): Int? {
        val row = rows.indexOfFirst { it.id == block }.takeIf { it >= 0 } ?: return null
        return row + (if (hasEarlier) 1 else 0)
    }
    var retainedBottomGap by remember(end, awaiting, tail, last?.id, submission) { mutableIntStateOf(0) }
    var scrollState by remember { mutableStateOf(ThreadScrollState()) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val resultId = state.view.resultId
    if (!resultId.isNullOrBlank() && state.loaded && !state.deleted && !state.running && !readingPaused &&
        !covered && !apart && last != null && scrollState.hasPositionedInitial
    ) {
        LaunchedEffect(resultId, last.id, lifecycle) {
            // Wait for this transcript's layout, not a restored history window or a previous frame.
            withFrameNanos { }
            snapshotFlow {
                val layout = listState.layoutInfo
                layout.visibleItemsInfo.any { item ->
                    item.key == last.id && item.offset < layout.viewportEndOffset &&
                        item.offset + item.size > layout.viewportStartOffset
                }
            }.first { it }
            if (lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) onResultVisible(resultId)
        }
    }
    val befores = state.earlierBefore to state.historyBefore
    var previousHistory by remember { mutableStateOf(befores) }
    val prepend = if (scrollState.hasPositionedInitial && previousHistory != befores) {
        val viewport = listState.layoutInfo
        val first = viewport.visibleItemsInfo.firstOrNull { it.index == listState.firstVisibleItemIndex }
        // Compose keeps a surviving first key. If it is a history control instead, keep the first visible transcript row.
        if (first?.key == EARLIER_ITEM_KEY || first?.key == HISTORY_END_ITEM_KEY ||
            (first?.key as? String)?.let(::rowIndex) == null) {
            val anchor = viewport.visibleItemsInfo.firstNotNullOfOrNull { item ->
                if (item.index < listState.firstVisibleItemIndex || item.offset + item.size <= viewport.viewportStartOffset) {
                    return@firstNotNullOfOrNull null
                }
                (item.key as? String)?.let(::rowIndex)?.let { it to item.offset }
            }
            anchor?.let { (index, offset) ->
                val gap = if (listState.canScrollForward) 0 else viewport.visibleItemsInfo.lastOrNull()?.let { lastVisible ->
                    (viewport.viewportEndOffset - with(density) { bottomPadding.roundToPx() } - lastVisible.offset - lastVisible.size).coerceAtLeast(0)
                } ?: 0
                Triple(index, offset, gap)
            }
        } else null
    } else null
    SideEffect {
        if (prepend != null) {
            val (index, offset, gap) = prepend
            retainedBottomGap = gap
            listState.requestScrollToItem(index, -offset)
        }
        previousHistory = befores
    }
    val bottomGap = with(density) { (prepend?.third ?: retainedBottomGap).toDp() }
    val bottomThresholdPx = with(LocalDensity.current) { 48.dp.roundToPx() }
    var jumpingToBottom by remember { mutableStateOf(false) }
    var handledSubmission by remember { mutableIntStateOf(submission) }
    var sendFollowCanceledDuringPause by remember { mutableStateOf(false) }
    var wasCovered by remember { mutableStateOf(false) }
    val coroutineScope = rememberCoroutineScope()

    val nestedScroll = remember(listState) {
        object : NestedScrollConnection {
            override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
                if (source == NestedScrollSource.UserInput) {
                    if (available.y != 0f && !scrollState.hasPositionedInitial) readingVisit.interrupt(keepViewport = true)
                    scrollState = onUserScrollDelta(scrollState, available.y, listState.canScrollBackward)
                }
                return Offset.Zero
            }
        }
    }

    ThreadViewportObserver(
        listState = listState,
        bottomThresholdPx = bottomThresholdPx,
        hasPositionedInitial = scrollState.hasPositionedInitial && !covered,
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

    val saveReading by rememberUpdatedState(onSaveReading)
    val windowApart by rememberUpdatedState(apart)
    LaunchedEffect(readingPaused, scrollState, jumpingToBottom, bottomThresholdPx) {
        if (readingPaused || !scrollState.hasPositionedInitial || jumpingToBottom) return@LaunchedEffect
        snapshotFlow {
            val metrics = listState.viewportMetrics()
            if (metrics.isScrollInProgress || metrics.totalItemsCount == 0) null
            else metrics to listState.savedReadingPosition()
        }.collect { viewport ->
            if (viewport != null) {
                val (metrics, position) = viewport
                val nearBottom = isNearBottom(metrics, bottomThresholdPx)
                if (scrollState.pinnedToBottom && nearBottom && !windowApart) saveReading(null)
                else if (!scrollState.pinnedToBottom && !nearBottom) position?.let(saveReading)
            }
        }
    }

    // Each end of the thread reads its next page while the reader is still a screen and a half from it, once it has settled
    // on its first position: before that, a restore may be about to show another window.
    val earlierStatus by rememberUpdatedState(state.earlier)
    val laterStatus by rememberUpdatedState(state.later)
    LaunchedEffect(listState, readingPaused, scrollState.hasPositionedInitial, hasEarlier, apart) {
        if (readingPaused || !scrollState.hasPositionedInitial) return@LaunchedEffect
        snapshotFlow { listState.layoutInfo.endsInReach() to (earlierStatus to laterStatus) }.collect { (reach, statuses) ->
            if (hasEarlier && reach.first && statuses.first == EarlierHistory.Ready) actions.loadEarlier()
            else if (apart && reach.second && statuses.second == EarlierHistory.Ready) actions.loadLater()
        }
    }

    LaunchedEffect(readingPaused, scrollState.followAfterSend) {
        if (!readingPaused) {
            sendFollowCanceledDuringPause = false
        } else if (scrollState.followAfterSend) {
            sendFollowCanceledDuringPause = true
            scrollState = scrollState.copy(followAfterSend = false)
        }
    }
    val followSend = scrollState.followAfterSend && scrollState.hasPositionedInitial && !readingPaused && !covered && !apart
    LaunchedEffect(listState, followSend) {
        if (!followSend) return@LaunchedEffect
        // A later measure can move the tail without changing any transcript row keys or the IME inset.
        snapshotFlow {
            listState.viewportMetrics().takeIf { it.canScrollForward && !it.isScrollInProgress && !jumpingToBottom }
        }.collectLatest { viewport ->
            if (viewport != null && viewport.totalItemsCount > 0 && scrollState.followAfterSend && !listState.isScrollInProgress) {
                listState.scrollToItem(viewport.totalItemsCount - 1, Int.MAX_VALUE / 2)
            }
        }
    }
    val initialPositionPaused = readingPaused && !scrollState.hasPositionedInitial
    LaunchedEffect(end, awaiting, tail, last?.id, covered, submission,
        readingVisit.resolved, readingVisit.restore, readingVisit.keepViewport, initialPositionPaused, state.readingWindow, apart) {
        if (covered) {
            wasCovered = true
            return@LaunchedEffect
        }
        val justReturned = wasCovered
        wasCovered = false
        val submitted = submission != handledSubmission
        if (submitted) {
            handledSubmission = submission
            scrollState = onPromptSubmitted(scrollState)
        }
        if (count == 0) return@LaunchedEffect
        if (!scrollState.hasPositionedInitial) {
            if (!readingVisit.resolved || (initialPositionPaused && !submitted)) return@LaunchedEffect
            if (readingVisit.keepViewport && !submitted) {
                scrollState = ThreadScrollState(pinnedToBottom = false, hasPositionedInitial = true)
                return@LaunchedEffect
            }
            val restore = readingVisit.restore
            if (restore?.window != null && state.readingWindow !== restore.window) return@LaunchedEffect
            val index = restore?.position?.block?.let(::rowIndex)
            jumpingToBottom = true
            try {
                if (index == null) listState.scrollToItem(count - 1, Int.MAX_VALUE / 2)
                else listState.scrollToItem(index, -restore.position.offset)
            } finally {
                jumpingToBottom = false
            }
            scrollState = scrollState.copy(pinnedToBottom = index == null, hasPositionedInitial = true)
        } else if (submitted || (!apart && !justReturned && !scrollState.followAfterSend &&
                !(readingPaused && sendFollowCanceledDuringPause) && shouldAutoFollow(scrollState, listState.isScrollInProgress))) {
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
            val metrics = listState.viewportMetrics()
            windowApart || shouldShowScrollToBottom(scrollState, metrics, bottomThresholdPx) ||
                (!readingVisit.resolved && metrics.canScrollForward && !isNearBottom(metrics, bottomThresholdPx))
        }
    }

    val render: @Composable LazyItemScope.(Block) -> Unit = { block ->
        Box(Modifier.animateItem(fadeInSpec = Motion.base(), placementSpec = null, fadeOutSpec = null).rise { arrivals.take(block.id) }) {
            key(state.traceEpoch) {
                TranscriptBlock(
                    block = block,
                    pending = state.view.running && block === last,
                    traceEpoch = state.traceEpoch,
                    actions = actions,
                    onPreviewImage = onPreviewImage,
                )
            }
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

        rows.isEmpty() && !hasEarlier && !awaiting -> Box(
            modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 16.dp),
            contentAlignment = Alignment.BottomStart,
        ) {
            Text(stringResource(R.string.chat_empty_title), style = TextStyles.heading, color = colors.ink2)
        }

        else -> Box(modifier.fillMaxWidth()) {
            LazyColumn(
                state = listState,
                modifier = Modifier.fillMaxSize().nestedScroll(nestedScroll).testTag(CHAT_THREAD_TAG),
                contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = bottomPadding + bottomGap),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (hasEarlier) {
                    item(key = EARLIER_ITEM_KEY) { HistoryEdge(state.earlier, CHAT_HISTORY_START_TAG, onRetry = actions::loadEarlier) }
                }
                items(blocks, key = { it.id }, contentType = { it::class }, itemContent = render)
                if (apart) {
                    item(key = HISTORY_END_ITEM_KEY) { HistoryEdge(state.later, CHAT_HISTORY_END_TAG, onRetry = actions::loadLater) }
                }
                if (awaiting) {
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

            if (showScrollToBottom) {
                val jump by rememberUpdatedState<() -> Unit> {
                    val target = count - 1
                    if (apart) {
                        onSaveReading(null)
                        scrollState = ThreadScrollState(hasPositionedInitial = true)
                        actions.leaveWindow()
                    } else if (target >= 0) {
                        if (!scrollState.hasPositionedInitial) readingVisit.interrupt()
                        onSaveReading(null)
                        coroutineScope.launch {
                            jumpingToBottom = true
                            scrollState = ThreadScrollState(hasPositionedInitial = true)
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
                }
                DisposableEffect(Unit) {
                    onJumpChange { jump() }
                    onDispose { onJumpChange(null) }
                }
            }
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

private fun LazyListState.savedReadingPosition(): ReadingPosition? {
    val layout = layoutInfo
    return layout.visibleItemsInfo.firstNotNullOfOrNull { item ->
        if (item.offset + item.size <= layout.viewportStartOffset || item.offset >= layout.viewportEndOffset) return@firstNotNullOfOrNull null
        val block = item.key as? String ?: return@firstNotNullOfOrNull null
        ReadingPosition(block, item.offset).takeIf { it.valid }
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
        firstVisibleKey = info.visibleItemsInfo.firstOrNull { it.index == firstVisibleItemIndex }?.key,
    )
}

@Composable
private fun ScrollToBottomPill(
    streaming: Boolean,
    onClick: (() -> Unit)?,
) {
    val colors = Bangent.colors
    val label = stringResource(R.string.reading_scroll_to_bottom)
    val liveLabel = stringResource(R.string.reading_streaming_live)
    val source = remember { MutableInteractionSource() }
    val target = if (onClick == null) Modifier else Modifier
        .semantics(mergeDescendants = true) {
            contentDescription = label
            if (streaming) stateDescription = liveLabel
        }
        .clickable(source, indication = null, role = Role.Button, onClick = onClick)
    Box(target) {
        AnimatedVisibility(
            visible = onClick != null,
            enter = scaleIn(Motion.spatial(0.005f), initialScale = 0.82f) +
                slideInVertically(Motion.spatial(IntOffset.VisibilityThreshold)) { it / 3 } +
                fadeIn(Motion.base()),
            exit = scaleOut(Motion.fast(), targetScale = 0.85f) +
                slideOutVertically(Motion.fast()) { it / 3 } +
                fadeOut(Motion.fast()),
        ) {
            Row(
                Modifier
                    .heightIn(min = 44.dp)
                    .widthIn(min = 44.dp)
                    .pressScale(source)
                    .clip(CircleShape)
                    .background(colors.surface)
                    .border(1.dp, colors.hairline, CircleShape)
                    .indication(source, ripple(color = colors.ink))
                    .padding(horizontal = 8.dp),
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
