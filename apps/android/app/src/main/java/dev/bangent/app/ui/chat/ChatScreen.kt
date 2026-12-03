package dev.bangent.app.ui.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Archive
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.Terminal
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.bangent.app.R
import dev.bangent.app.data.string
import dev.bangent.app.data.stringList
import dev.bangent.app.data.contentBlocks
import dev.bangent.app.data.role
import dev.bangent.app.data.blockText
import dev.bangent.app.data.blockType
import dev.bangent.app.ui.components.DotLattice
import dev.bangent.app.ui.components.BrandMark
import dev.bangent.app.ui.components.SelectableMarkdown
import kotlinx.serialization.json.JsonObject
import java.text.NumberFormat

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ChatScreen(viewModel: ChatViewModel, onBack: () -> Unit) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val snackbar = remember { SnackbarHostState() }
    val listState = rememberLazyListState()
    var menu by remember { mutableStateOf(false) }
    var renaming by remember { mutableStateOf(false) }
    var deleting by remember { mutableStateOf(false) }
    var usage by remember { mutableStateOf(false) }
    var modelPicker by remember { mutableStateOf(false) }

    val messages = state.view.messages
    val streaming = state.view.streaming
    val itemCount = messages.size + if (streaming != null) 1 else 0

    LaunchedEffect(itemCount) {
        if (itemCount > 0) listState.animateScrollToItem(itemCount - 1)
    }
    LaunchedEffect(state.error) {
        val message = state.error ?: return@LaunchedEffect
        snackbar.showSnackbar(message)
        viewModel.dismissError()
    }
    LaunchedEffect(state.deleted) {
        if (state.deleted) onBack()
    }

    Scaffold(
        snackbarHost = { SnackbarHost(snackbar) },
        topBar = {
            TopAppBar(
                title = {
                    Column {
                        Text(
                            state.title.ifBlank { stringResource(R.string.new_chat) },
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            style = MaterialTheme.typography.titleMedium,
                        )
                        val status = when {
                            state.view.running -> stringResource(R.string.status_running)
                            state.view.host.status == "starting" -> stringResource(R.string.status_starting)
                            state.view.host.status == "exited" -> stringResource(R.string.status_exited)
                            else -> state.project
                        }
                        Text(
                            status,
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(
                            Icons.AutoMirrored.Outlined.ArrowBack,
                            contentDescription = stringResource(R.string.back),
                        )
                    }
                },
                actions = {
                    if (state.view.running) {
                        DotLattice(size = 20.dp, label = null, modifier = Modifier.padding(horizontal = 8.dp))
                    }
                    IconButton(onClick = { menu = true }) {
                        Icon(Icons.Outlined.MoreVert, contentDescription = null)
                    }
                    DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                        DropdownMenuItem(
                            text = { Text(stringResource(R.string.rename)) },
                            leadingIcon = { Icon(Icons.Outlined.Edit, contentDescription = null) },
                            onClick = {
                                menu = false
                                renaming = true
                            },
                        )
                        DropdownMenuItem(
                            text = { Text(stringResource(R.string.show_usage)) },
                            onClick = {
                                menu = false
                                usage = true
                                viewModel.loadStats()
                            },
                        )
                        DropdownMenuItem(
                            text = { Text(stringResource(R.string.model_picker)) },
                            onClick = {
                                menu = false
                                modelPicker = true
                                viewModel.loadChoices()
                            },
                        )
                        DropdownMenuItem(
                            text = { Text(stringResource(R.string.compact)) },
                            onClick = {
                                menu = false
                                viewModel.compact()
                            },
                        )
                        DropdownMenuItem(
                            text = { Text(stringResource(R.string.archive)) },
                            leadingIcon = { Icon(Icons.Outlined.Archive, contentDescription = null) },
                            onClick = {
                                menu = false
                                viewModel.archive(true)
                                onBack()
                            },
                        )
                        DropdownMenuItem(
                            text = { Text(stringResource(R.string.delete)) },
                            leadingIcon = { Icon(Icons.Outlined.Delete, contentDescription = null) },
                            onClick = {
                                menu = false
                                deleting = true
                            },
                        )
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.background),
            )
        },
    ) { padding ->
        Column(Modifier.fillMaxSize().padding(padding)) {
            StatusBanners(state, onTrust = viewModel::trust)
            Box(Modifier.weight(1f).fillMaxWidth()) {
                LazyColumn(
                    state = listState,
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(horizontal = 16.dp, vertical = 16.dp),
                    verticalArrangement = Arrangement.spacedBy(14.dp),
                ) {
                    if (itemCount == 0 && state.view.dialogs.isEmpty()) {
                        item(key = "empty") { EmptyChat() }
                    }
                    if (state.historyBefore != null) {
                        item(key = "earlier") {
                            Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                                if (state.loadingEarlier) {
                                    CircularProgressIndicator(Modifier.size(22.dp), strokeWidth = 2.dp)
                                } else {
                                    TextButton(onClick = viewModel::loadEarlier) {
                                        Text(stringResource(R.string.load_earlier))
                                    }
                                }
                            }
                        }
                    }
                    items(messages.size, key = { index -> "message-$index" }) { index ->
                        MessageBubble(
                            messages[index],
                            state.view.tools,
                            loadResult = viewModel::loadToolResult,
                        )
                    }
                    streaming?.let {
                        item(key = "streaming") {
                            MessageBubble(it, state.view.tools, loadResult = viewModel::loadToolResult)
                        }
                    }
                }
            }

            state.view.dialogs.forEach { dialog ->
                DialogCard(
                    dialog = dialog,
                    onValue = { viewModel.answerValue(dialog.string("id").orEmpty(), it) },
                    onConfirm = { viewModel.answerConfirmed(dialog.string("id").orEmpty(), it) },
                    onCancel = { viewModel.cancelDialog(dialog.string("id").orEmpty()) },
                )
            }

            val queue = state.view.queue
            if (queue.steering.isNotEmpty() || queue.followUp.isNotEmpty()) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    if (queue.steering.isNotEmpty()) {
                        Text(
                            stringResource(R.string.queued_steering, queue.steering.size),
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    if (queue.followUp.isNotEmpty()) {
                        Text(
                            stringResource(R.string.queued_follow_up, queue.followUp.size),
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }

            Composer(
                draft = state.draft,
                running = state.view.running,
                onDraftChange = viewModel::onDraftChange,
                onSend = { viewModel.send(state.draft) },
                onStop = viewModel::abort,
                modifier = Modifier
                    .padding(horizontal = 16.dp, vertical = 10.dp)
                    .imePadding()
                    .navigationBarsPadding(),
            )
        }
    }

    if (modelPicker) {
        ModelPickerSheet(
            state = state,
            onSelectModel = viewModel::selectModel,
            onSelectThinking = viewModel::selectThinking,
            onDismiss = { modelPicker = false },
        )
    }

    if (renaming) {
        var title by remember { mutableStateOf(state.title) }
        AlertDialog(
            onDismissRequest = { renaming = false },
            title = { Text(stringResource(R.string.rename_chat)) },
            text = {
                OutlinedTextField(
                    value = title,
                    onValueChange = { title = it },
                    singleLine = true,
                    shape = MaterialTheme.shapes.large,
                )
            },
            confirmButton = {
                TextButton(
                    enabled = title.isNotBlank(),
                    onClick = {
                        viewModel.rename(title)
                        renaming = false
                    },
                ) { Text(stringResource(R.string.save)) }
            },
            dismissButton = {
                TextButton(onClick = { renaming = false }) { Text(stringResource(R.string.cancel)) }
            },
        )
    }

    if (deleting) {
        AlertDialog(
            onDismissRequest = { deleting = false },
            title = { Text(stringResource(R.string.delete_chat_title)) },
            text = { Text(stringResource(R.string.delete_chat_body)) },
            confirmButton = {
                TextButton(
                    onClick = {
                        deleting = false
                        viewModel.delete()
                    },
                ) { Text(stringResource(R.string.delete)) }
            },
            dismissButton = {
                TextButton(onClick = { deleting = false }) { Text(stringResource(R.string.cancel)) }
            },
        )
    }

    if (usage) {
        UsageDialog(state, onDismiss = { usage = false })
    }
}

@Composable
private fun EmptyChat() {
    Column(
        modifier = Modifier.fillMaxWidth().padding(top = 64.dp, bottom = 24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        BrandMark(size = 48.dp)
        Text(
            stringResource(R.string.chat_empty_title),
            style = MaterialTheme.typography.titleLarge,
            textAlign = TextAlign.Center,
        )
        Text(
            stringResource(R.string.chat_empty_body),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
            modifier = Modifier.padding(horizontal = 24.dp),
        )
    }
}

@Composable
private fun StatusBanners(state: ChatUiState, onTrust: (String) -> Unit) {
    val trust = state.trust
    if (trust != null) {
        Banner(
            title = stringResource(R.string.trust_title),
            body = stringResource(R.string.trust_body, trust.cwd),
            container = MaterialTheme.colorScheme.tertiaryContainer,
            content = MaterialTheme.colorScheme.onTertiaryContainer,
        ) {
            Row(Modifier.padding(start = 20.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                TextButton(onClick = { onTrust("trust") }) { Text(stringResource(R.string.trust_once)) }
                TextButton(onClick = { onTrust("trust-parent") }) { Text(stringResource(R.string.trust_parent)) }
                TextButton(onClick = { onTrust("distrust") }) { Text(stringResource(R.string.trust_distrust)) }
            }
        }
    }
    val retry = state.view.retry
    if (retry != null) {
        Banner(
            title = stringResource(R.string.retrying, retry.attempt, retry.maxAttempts),
            body = retry.errorMessage,
            container = MaterialTheme.colorScheme.errorContainer,
            content = MaterialTheme.colorScheme.onErrorContainer,
        )
    }
    val compacting = state.view.compacting
    if (compacting != null) {
        Banner(
            title = stringResource(R.string.compacting),
            body = compacting,
            container = MaterialTheme.colorScheme.secondaryContainer,
            content = MaterialTheme.colorScheme.onSecondaryContainer,
        )
    }
    val host = state.view.host
    if (host.status == "exited") {
        Banner(
            title = stringResource(R.string.stopped_hint),
            body = host.error.orEmpty(),
            container = MaterialTheme.colorScheme.surfaceContainerHigh,
            content = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
    state.view.bash?.let { bash ->
        Surface(
            color = MaterialTheme.colorScheme.surfaceContainerHighest,
            shape = MaterialTheme.shapes.medium,
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
        ) {
            Row(Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Outlined.Terminal, contentDescription = null, modifier = Modifier.padding(end = 10.dp))
                Column(Modifier.weight(1f)) {
                    Text(
                        bash.command,
                        style = MaterialTheme.typography.labelMedium,
                        fontFamily = FontFamily.Monospace,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (bash.output.isNotBlank()) {
                        Text(
                            bash.output.lineSequence().toList().takeLast(3).joinToString("\n"),
                            style = MaterialTheme.typography.bodySmall,
                            fontFamily = FontFamily.Monospace,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 3,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }
        }
    }
    val notices = state.view.notices
    if (notices.isNotEmpty()) {
        val notice = notices.last()
        Banner(
            title = notice.message,
            body = "",
            container = if (notice.kind == "error") MaterialTheme.colorScheme.errorContainer else MaterialTheme.colorScheme.surfaceContainerHigh,
            content = if (notice.kind == "error") MaterialTheme.colorScheme.onErrorContainer else MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

@Composable
private fun Banner(
    title: String,
    body: String,
    container: androidx.compose.ui.graphics.Color,
    content: androidx.compose.ui.graphics.Color,
    actions: (@Composable () -> Unit)? = null,
) {
    Surface(
        color = container,
        contentColor = content,
        shape = MaterialTheme.shapes.medium,
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
    ) {
        Column(Modifier.padding(horizontal = 16.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Icon(Icons.Outlined.ErrorOutline, contentDescription = null)
                Text(title, style = MaterialTheme.typography.titleSmall)
            }
            if (body.isNotBlank()) {
                Text(body, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(start = 32.dp))
            }
            actions?.invoke()
        }
    }
}

@Composable
private fun DialogCard(
    dialog: JsonObject,
    onValue: (String) -> Unit,
    onConfirm: (Boolean) -> Unit,
    onCancel: () -> Unit,
) {
    val method = dialog.string("method") ?: dialog.string("type") ?: "confirm"
    val title = dialog.string("title") ?: stringResource(R.string.dialog_select)
    var text by remember(dialog.string("id")) { mutableStateOf(dialog.string("prefill") ?: "") }

    Surface(
        color = MaterialTheme.colorScheme.secondaryContainer,
        contentColor = MaterialTheme.colorScheme.onSecondaryContainer,
        shape = MaterialTheme.shapes.large,
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp),
    ) {
        Column(
            Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(title, style = MaterialTheme.typography.titleMedium)
            when (method) {
                "select" -> {
                    Column(Modifier.heightIn(max = 260.dp).verticalScroll(rememberScrollState())) {
                        dialog.stringList("options").forEach { option ->
                            TextButton(onClick = { onValue(option) }, modifier = Modifier.fillMaxWidth()) {
                                Text(option, Modifier.fillMaxWidth(), textAlign = TextAlign.Start)
                            }
                        }
                    }
                    TextButton(onClick = onCancel, modifier = Modifier.align(Alignment.End)) {
                        Text(stringResource(R.string.cancel))
                    }
                }

                "confirm" -> {
                    dialog.string("message")?.let { message ->
                        Text(message, style = MaterialTheme.typography.bodyMedium)
                    }
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                        TextButton(onClick = onCancel) { Text(stringResource(R.string.cancel)) }
                        TextButton(onClick = { onConfirm(true) }) { Text(stringResource(R.string.dialog_submit)) }
                    }
                }

                "input" -> {
                    OutlinedTextField(
                        value = text,
                        onValueChange = { text = it },
                        singleLine = true,
                        shape = MaterialTheme.shapes.medium,
                        placeholder = { dialog.string("placeholder")?.let { Text(it) } },
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                        TextButton(onClick = onCancel) { Text(stringResource(R.string.cancel)) }
                        TextButton(enabled = text.isNotBlank(), onClick = { onValue(text) }) {
                            Text(stringResource(R.string.dialog_submit))
                        }
                    }
                }

                "editor" -> {
                    OutlinedTextField(
                        value = text,
                        onValueChange = { text = it },
                        shape = MaterialTheme.shapes.medium,
                        minLines = 4,
                        modifier = Modifier.fillMaxWidth(),
                        keyboardOptions = KeyboardOptions.Default,
                    )
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                        TextButton(onClick = onCancel) { Text(stringResource(R.string.cancel)) }
                        TextButton(onClick = { onValue(text) }) { Text(stringResource(R.string.dialog_submit)) }
                    }
                }

                else -> {
                    TextButton(onClick = onCancel, modifier = Modifier.align(Alignment.End)) {
                        Text(stringResource(R.string.close))
                    }
                }
            }
        }
    }
}

@Composable
private fun UsageDialog(state: ChatUiState, onDismiss: () -> Unit) {
    val stats = state.stats
    val usage = stats?.contextUsage
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.usage_title)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                if (usage == null || usage.contextWindow <= 0) {
                    Text(stringResource(R.string.usage_unknown), style = MaterialTheme.typography.bodyMedium)
                } else {
                    val percent = usage.percent ?: 0.0
                    LinearProgressIndicator(
                        progress = { (percent / 100.0).toFloat().coerceIn(0f, 1f) },
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Text(
                        stringResource(R.string.context_percent, percent.toInt()),
                        style = MaterialTheme.typography.bodyMedium,
                    )
                    Text(
                        stringResource(
                            R.string.context_used,
                            format(usage.tokens ?: 0),
                            format(usage.contextWindow),
                        ),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                stats?.tokens?.let { tokens ->
                    HorizontalDivider()
                    Text(
                        "in ${tokens.string("input") ?: "0"} · out ${tokens.string("output") ?: "0"}",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        },
        confirmButton = {
            TextButton(onClick = onDismiss) { Text(stringResource(R.string.close)) }
        },
    )
}

private fun format(value: Number): String = NumberFormat.getIntegerInstance().format(value)
