package dev.bangent.app.ui.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.AttachFile
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material.icons.outlined.Schedule
import androidx.compose.material.icons.rounded.ArrowUpward
import androidx.compose.material.icons.rounded.Stop
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.bangent.app.R
import dev.bangent.app.data.BuiltinCommand
import dev.bangent.app.data.CommandDto
import dev.bangent.app.data.ComposerItem
import dev.bangent.app.data.ComposerModel
import dev.bangent.app.data.Edit
import dev.bangent.app.data.PickedFile
import dev.bangent.app.data.Trigger
import dev.bangent.app.data.formatMegabytes
import dev.bangent.app.ui.components.DotLattice
import dev.bangent.app.ui.components.pressScale
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.interaction.MutableInteractionSource
import dev.bangent.app.ui.components.Hairline
import dev.bangent.app.ui.components.IconAction
import dev.bangent.app.ui.theme.Bangent
import dev.bangent.app.ui.theme.Radius
import dev.bangent.app.ui.theme.TextStyles

/**
 * One editing surface in one order: write, attach, choose a model and thinking level, then stop or send.
 * While Pi works Stop stays beside Send, a message sent then steers the run, and the clock queues it until the run is done.
 * `/` at the start of the draft lists commands; `@` after a space lists project files; `!` runs a shell command.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun Composer(
    draft: String,
    attachments: List<PickedFile>,
    running: Boolean,
    sending: Boolean,
    model: String?,
    thinkingLevel: String?,
    contextPercent: Int?,
    commands: List<CommandDto>,
    mentionFiles: List<String>,
    onDraftChange: (String) -> Unit,
    onSend: (behavior: String?) -> Unit,
    onStop: () -> Unit,
    onModel: () -> Unit,
    onUsage: () -> Unit,
    onAttach: () -> Unit,
    onRemoveAttachment: (Int) -> Unit,
    onCommand: (BuiltinCommand) -> Unit,
    onWantCommands: () -> Unit,
    onMentionQuery: (String?) -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Bangent.colors
    val placeholder = stringResource(R.string.chat_placeholder)
    var field by remember { mutableStateOf(TextFieldValue(draft, TextRange(draft.length))) }
    // Drafts this field handed up, oldest first: the view model echoes them back, possibly skipping some, and only a draft that
    // is not among them (a load, or the clear after a send) replaces what is being typed.
    val echoes = remember { ArrayDeque<String>() }
    LaunchedEffect(draft) {
        val at = echoes.indexOf(draft)
        if (at >= 0) {
            repeat(at + 1) { echoes.removeFirst() }
        } else {
            echoes.clear()
            if (field.text != draft) field = TextFieldValue(draft, TextRange(draft.length))
        }
    }
    var focused by remember { mutableStateOf(false) }
    var dismissedAt by remember { mutableStateOf<Int?>(null) }

    val trigger = if (focused) ComposerModel.detectTrigger(field.text, field.selection.end) else null
    LaunchedEffect(trigger?.start) {
        if (trigger == null || trigger.start != dismissedAt) dismissedAt = null
    }
    val open = trigger != null && trigger.start != dismissedAt
    LaunchedEffect(open, trigger?.kind, trigger?.query) {
        onMentionQuery(if (open && trigger?.kind == Trigger.Kind.Mention) trigger.query else null)
        if (open && trigger?.kind == Trigger.Kind.Command) onWantCommands()
    }
    val items = when {
        !open || trigger == null -> emptyList()
        trigger.kind == Trigger.Kind.Mention -> ComposerModel.mentionItems(mentionFiles, trigger.query)
        else -> ComposerModel.commandItems(commands, trigger.query)
    }

    fun change(next: TextFieldValue) {
        val text = field.text
        field = next
        if (next.text != text) {
            echoes.addLast(next.text)
            onDraftChange(next.text)
        }
    }

    fun edit(next: Edit) = change(TextFieldValue(next.value, TextRange(next.caret)))

    fun choose(item: ComposerItem) {
        val token = trigger ?: return
        val command = BuiltinCommand.of(item)
        if (token.kind == Trigger.Kind.Command && command != null) {
            edit(ComposerModel.removeTrigger(field.text, token))
            if (command == BuiltinCommand.Model || command == BuiltinCommand.Thinking) onModel() else onCommand(command)
            return
        }
        edit(ComposerModel.insertReference(field.text, token, item.insert))
    }

    Column(
        modifier
            .fillMaxWidth()
            .background(colors.surface, Radius.lg)
            .border(1.dp, colors.fieldEdge, Radius.lg)
            .padding(4.dp),
    ) {
        if (open && trigger != null) {
            Suggestions(
                items = items,
                empty = stringResource(if (trigger.kind == Trigger.Kind.Command) R.string.no_commands else R.string.no_files),
                onChoose = ::choose,
                onDismiss = { dismissedAt = trigger.start },
            )
        }
        if (attachments.isNotEmpty()) {
            FlowRow(
                Modifier.fillMaxWidth().padding(horizontal = 4.dp, vertical = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                attachments.forEachIndexed { index, file -> AttachmentChip(file, onRemove = { onRemoveAttachment(index) }) }
            }
        }
        BasicTextField(
            value = field,
            onValueChange = ::change,
            textStyle = TextStyles.body.copy(color = colors.ink),
            cursorBrush = SolidColor(colors.ink),
            maxLines = 8,
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Default),
            modifier = Modifier
                .fillMaxWidth()
                .onFocusChanged { focused = it.isFocused }
                .semantics { contentDescription = placeholder },
            decorationBox = { inner ->
                Box(Modifier.fillMaxWidth().heightIn(min = 44.dp).padding(horizontal = 10.dp, vertical = 10.dp)) {
                    if (field.text.isEmpty()) Text(placeholder, style = TextStyles.body, color = colors.ink2)
                    inner()
                }
            },
        )
        Row(verticalAlignment = Alignment.CenterVertically) {
            IconAction(Icons.Outlined.AttachFile, stringResource(R.string.attach), onAttach, enabled = !sending)
            Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically) {
                Picker(model ?: stringResource(R.string.model), onModel, Modifier.widthIn(max = 168.dp))
                if (thinkingLevel != null) Picker(thinkingLevel, onModel)
            }
            if (contextPercent != null) {
                Text(
                    "$contextPercent%",
                    style = TextStyles.mono,
                    color = colors.ink2,
                    modifier = Modifier
                        .heightIn(min = 44.dp)
                        .clickable(role = Role.Button, onClickLabel = stringResource(R.string.show_usage), onClick = onUsage)
                        .padding(horizontal = 8.dp, vertical = 12.dp),
                )
            }
            val canSend = (field.text.isNotBlank() || attachments.isNotEmpty()) && !sending
            if (running) {
                RoundAction(Icons.Rounded.Stop, stringResource(R.string.stop), onStop, fill = colors.surface, glyph = colors.ink, edge = colors.hairline)
                if (canSend) {
                    RoundAction(
                        Icons.Outlined.Schedule,
                        stringResource(R.string.send_after_run),
                        { onSend("followUp") },
                        fill = colors.surface,
                        glyph = colors.ink,
                        edge = colors.hairline,
                    )
                }
            }
            if (sending) {
                Box(Modifier.size(44.dp), contentAlignment = Alignment.Center) {
                    DotLattice(size = 18.dp, color = colors.ink2, label = stringResource(R.string.working))
                }
            } else {
                RoundAction(
                    icon = Icons.Rounded.ArrowUpward,
                    label = stringResource(R.string.send),
                    onClick = { onSend(null) },
                    enabled = canSend,
                    fill = if (canSend) colors.ink else colors.surface2,
                    glyph = if (canSend) colors.surface else colors.ink2,
                )
            }
        }
    }
}

/** The open `/` or `@` list, inside the composer's one boundary, above what is being written. */
@Composable
private fun Suggestions(items: List<ComposerItem>, empty: String, onChoose: (ComposerItem) -> Unit, onDismiss: () -> Unit) {
    val colors = Bangent.colors
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.Top) {
        Column(
            Modifier
                .weight(1f)
                .heightIn(max = 220.dp)
                .verticalScroll(rememberScrollState()),
        ) {
            if (items.isEmpty()) {
                Text(empty, style = TextStyles.caption, color = colors.ink2, modifier = Modifier.padding(horizontal = 10.dp, vertical = 12.dp))
            }
            items.forEach { item ->
                if (item.separated) Hairline(Modifier.padding(vertical = 4.dp))
                Column(
                    Modifier
                        .fillMaxWidth()
                        .heightIn(min = 44.dp)
                        .clickable(role = Role.Button) { onChoose(item) }
                        .padding(horizontal = 10.dp, vertical = 8.dp),
                    verticalArrangement = Arrangement.Center,
                ) {
                    Text(item.label, style = TextStyles.mono, color = colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    item.detail?.takeIf { it.isNotBlank() }?.let {
                        Text(it, style = TextStyles.caption, color = colors.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
        }
        IconAction(Icons.Outlined.Close, stringResource(R.string.close), onDismiss)
    }
    Hairline()
}

@Composable
private fun AttachmentChip(file: PickedFile, onRemove: () -> Unit) {
    val colors = Bangent.colors
    Row(
        Modifier
            .widthIn(max = 240.dp)
            .background(colors.surface2, Radius.sm)
            .padding(start = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f, fill = false)) {
            Text(file.name, style = TextStyles.caption, color = colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(formatMegabytes(file.size), style = TextStyles.mono, color = colors.ink2, maxLines = 1)
        }
        IconAction(Icons.Outlined.Close, stringResource(R.string.remove_file, file.name), onRemove)
    }
}

@Composable
private fun Picker(label: String, onClick: () -> Unit, modifier: Modifier = Modifier) {
    val colors = Bangent.colors
    Row(
        modifier
            .heightIn(min = 44.dp)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        Text(label, style = TextStyles.caption, color = colors.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
        Icon(Icons.Outlined.KeyboardArrowDown, null, tint = colors.ink2, modifier = Modifier.size(16.dp))
    }
}

/** A 36 dp round glyph inside a 44 dp touch target. */
@Composable
private fun RoundAction(
    icon: ImageVector,
    label: String,
    onClick: () -> Unit,
    fill: Color,
    glyph: Color,
    enabled: Boolean = true,
    edge: Color? = null,
) {
    val source = remember { MutableInteractionSource() }
    Box(
        Modifier
            .size(44.dp)
            .clickable(source, LocalIndication.current, enabled = enabled, role = Role.Button, onClickLabel = label, onClick = onClick)
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier
                .size(36.dp)
                .pressScale(source)
                .background(fill, CircleShape)
                .then(if (edge != null) Modifier.border(1.dp, edge, CircleShape) else Modifier),
            contentAlignment = Alignment.Center,
        ) {
            Icon(icon, contentDescription = null, tint = glyph, modifier = Modifier.size(18.dp))
        }
    }
}
