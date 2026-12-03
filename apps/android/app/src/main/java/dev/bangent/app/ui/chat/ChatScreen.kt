package dev.bangent.app.ui.chat

import androidx.compose.foundation.background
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
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.MoreHoriz
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.bangent.app.R
import dev.bangent.app.data.Block
import dev.bangent.app.data.Transcript
import dev.bangent.app.data.string
import dev.bangent.app.data.stringList
import dev.bangent.app.ui.components.DotLattice
import dev.bangent.app.ui.components.Field
import dev.bangent.app.ui.components.IconAction
import dev.bangent.app.ui.components.Menu
import dev.bangent.app.ui.components.MenuItem
import dev.bangent.app.ui.components.PrimaryButton
import dev.bangent.app.ui.components.QuietButton
import dev.bangent.app.ui.components.SecondaryButton
import dev.bangent.app.ui.theme.Bangent
import dev.bangent.app.ui.theme.Radius
import dev.bangent.app.ui.theme.TextStyles
import kotlinx.serialization.json.JsonObject
import java.text.NumberFormat

@Composable
fun ChatScreen(viewModel: ChatViewModel, onBack: () -> Unit) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    ChatScreen(state = state, actions = viewModel, onBack = onBack)
}

@Composable
fun ChatScreen(state: ChatUiState, actions: ChatActions, onBack: () -> Unit) {
    val snackbar = remember { SnackbarHostState() }
    var renaming by remember { mutableStateOf(false) }
    var deleting by remember { mutableStateOf(false) }
    var usage by remember { mutableStateOf(false) }
    var modelPicker by remember { mutableStateOf(false) }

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
                onArchive = {
                    actions.archive(true)
                    onBack()
                },
                onDelete = { deleting = true },
            )
            Thread(state, actions, Modifier.weight(1f))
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
                    running = state.view.running,
                    model = selected?.name ?: state.modelName,
                    thinkingLevel = state.thinkingLevel,
                    contextPercent = state.stats?.contextUsage?.takeIf { it.contextWindow > 0 }?.percent?.toInt(),
                    onDraftChange = actions::onDraftChange,
                    onSend = { actions.send(state.draft) },
                    onStop = actions::abort,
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
        var title by remember { mutableStateOf(state.title) }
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
}

@Composable
private fun ChatTopBar(
    state: ChatUiState,
    onBack: () -> Unit,
    onRename: () -> Unit,
    onCompact: () -> Unit,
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
        Box {
            IconAction(Icons.Outlined.MoreHoriz, stringResource(R.string.more), onClick = { menu = true })
            Menu(expanded = menu, onDismiss = { menu = false }) {
                MenuItem(stringResource(R.string.rename), onClick = { menu = false; onRename() })
                MenuItem(stringResource(R.string.compact), onClick = { menu = false; onCompact() })
                MenuItem(stringResource(R.string.archive), onClick = { menu = false; onArchive() })
                MenuItem(stringResource(R.string.delete), danger = true, onClick = { menu = false; onDelete() })
            }
        }
    }
}

@Composable
private fun Thread(state: ChatUiState, actions: ChatActions, modifier: Modifier) {
    val colors = Bangent.colors
    val blocks = remember(state.view, state.base) { Transcript.blocks(state.view, state.base) }
    val listState = rememberLazyListState()
    val last = blocks.lastOrNull()
    val tail = when (last) {
        is Block.Text -> last.text.length
        is Block.Trace -> last.items.size
        is Block.Bash -> last.output.length
        else -> 0
    }
    LaunchedEffect(last?.id, state.view.awaitingResponse) {
        if (blocks.isNotEmpty()) listState.scrollToItem(listState.layoutInfo.totalItemsCount.coerceAtLeast(1) - 1, Int.MAX_VALUE / 2)
    }
    LaunchedEffect(tail) {
        val info = listState.layoutInfo
        val nearEnd = (info.visibleItemsInfo.lastOrNull()?.index ?: 0) >= info.totalItemsCount - 2
        if (nearEnd && info.totalItemsCount > 0) listState.scrollToItem(info.totalItemsCount - 1, Int.MAX_VALUE / 2)
    }

    when {
        blocks.isEmpty() && state.loading -> Box(modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
            DotLattice(size = 24.dp, color = colors.ink2, label = stringResource(R.string.working))
        }

        blocks.isEmpty() && !state.view.awaitingResponse -> Box(
            modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 16.dp),
            contentAlignment = Alignment.BottomStart,
        ) {
            Text(stringResource(R.string.chat_empty_title), style = TextStyles.heading, color = colors.ink2)
        }

        else -> LazyColumn(
            state = listState,
            modifier = modifier.fillMaxWidth(),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (state.historyBefore != null) {
                item(key = "earlier") {
                    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                        if (state.loadingEarlier) {
                            DotLattice(size = 16.dp, color = colors.ink2, label = null, modifier = Modifier.padding(12.dp))
                        } else {
                            QuietButton(stringResource(R.string.load_earlier), onClick = actions::loadEarlier)
                        }
                    }
                }
            }
            items(blocks, key = { it.id }, contentType = { it::class }) { block ->
                TranscriptBlock(
                    block = block,
                    pending = state.view.running && block === last,
                    loadResult = actions::loadToolResult,
                )
            }
            if (state.view.awaitingResponse) {
                item(key = "awaiting") {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.heightIn(min = 40.dp)) {
                        DotLattice(size = 14.dp, color = colors.ink2, label = null)
                        Text(stringResource(R.string.awaiting_response), style = TextStyles.caption, color = colors.ink2)
                    }
                }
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
    var text by remember(id) { mutableStateOf(dialog.string("prefill") ?: "") }
    val cancel = @Composable { QuietButton(stringResource(R.string.cancel), onClick = { actions.cancelDialog(id) }) }
    when (method) {
        "select" -> AskFrame(
            title = title,
            body = dialog.string("message"),
            content = {
                Column(
                    Modifier.heightIn(max = 280.dp).verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    dialog.stringList("options").forEach { option ->
                        Text(
                            option,
                            style = TextStyles.body,
                            color = colors.ink,
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 44.dp)
                                .background(colors.surface2, Radius.sm)
                                .clickable(role = Role.Button) { actions.answerValue(id, option) }
                                .padding(horizontal = 12.dp, vertical = 10.dp),
                        )
                    }
                }
            },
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
    val colors = Bangent.colors
    val stats = state.stats
    val usage = stats?.contextUsage
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.usage_title), style = TextStyles.heading) },
        text = {
            Column(Modifier.widthIn(min = 240.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                if (usage != null) {
                    val percent = usage.percent ?: 0.0
                    LinearProgressIndicator(
                        progress = { (percent / 100.0).toFloat().coerceIn(0f, 1f) },
                        modifier = Modifier.fillMaxWidth(),
                        color = colors.ink,
                        trackColor = colors.surface2,
                        drawStopIndicator = {},
                    )
                    Text(
                        stringResource(R.string.context_used, format(usage.tokens ?: 0), format(usage.contextWindow)),
                        style = TextStyles.mono,
                        color = colors.ink,
                    )
                }
                stats?.tokens?.let { tokens ->
                    Text(
                        "in ${tokens.string("input") ?: "0"} · out ${tokens.string("output") ?: "0"}",
                        style = TextStyles.mono,
                        color = colors.ink2,
                    )
                }
            }
        },
        confirmButton = { QuietButton(stringResource(R.string.close), onClick = onDismiss) },
    )
}

private fun format(value: Number): String = NumberFormat.getIntegerInstance().format(value)
