package dev.bangent.app.ui.chat

import android.graphics.Bitmap
import android.util.LruCache
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.VisibilityThreshold
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.Image
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.indication
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.AttachFile
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.ContentPaste
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.Image
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material.icons.outlined.Schedule
import androidx.compose.material.icons.rounded.ArrowUpward
import androidx.compose.material.icons.rounded.Stop
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import dev.bangent.app.R
import dev.bangent.app.data.BuiltinCommand
import dev.bangent.app.data.CommandDto
import dev.bangent.app.data.ComposerItem
import dev.bangent.app.data.ComposerModel
import dev.bangent.app.data.Edit
import dev.bangent.app.data.MAX_ATTACHMENT_BYTES
import dev.bangent.app.data.PickedFile
import dev.bangent.app.data.Trigger
import dev.bangent.app.data.attachmentTypeLabel
import dev.bangent.app.data.formatAttachmentSize
import dev.bangent.app.ui.components.BitmapPreviewDialog
import dev.bangent.app.ui.components.DotLattice
import dev.bangent.app.ui.components.Hairline
import dev.bangent.app.ui.components.IconAction
import dev.bangent.app.ui.components.QuietButton
import dev.bangent.app.ui.components.decodeSampledBitmap
import dev.bangent.app.ui.components.pressScale
import dev.bangent.app.ui.theme.Bangent
import dev.bangent.app.ui.theme.Motion
import dev.bangent.app.ui.theme.Radius
import dev.bangent.app.ui.theme.TextStyles
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * One editing surface in one order: write, attach, choose a model and thinking level, then stop or send.
 * While Pi works Stop stays beside Send, a message sent then steers the run, and the clock queues it until the run is done.
 * `/` at the start of the draft lists commands; `@` after a space lists project files; `!` runs a shell command.
 */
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
    onAttachPhotos: (() -> Unit)? = null,
    hasClipboardImage: Boolean = false,
    onPasteClipboardImage: (() -> Unit)? = null,
    onPreviewAttachment: ((PickedFile) -> Unit)? = null,
    addingAttachments: Boolean = false,
    attachmentMessages: List<String> = emptyList(),
    onCancelAttachmentPick: () -> Unit = {},
    onDismissAttachmentMessages: () -> Unit = {},
) {
    val colors = Bangent.colors
    val placeholder = stringResource(R.string.chat_placeholder)
    // While Pi works the empty field says what sending does now; the field keeps its name for TalkBack and tests.
    val hint = if (running) stringResource(R.string.chat_steer_placeholder) else placeholder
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
        if (addingAttachments || attachmentMessages.isNotEmpty()) {
            AttachmentStatus(addingAttachments, attachmentMessages, onCancelAttachmentPick, onDismissAttachmentMessages)
        }
        AnimatedVisibility(
            visible = hasClipboardImage && onPasteClipboardImage != null && !sending && !addingAttachments,
            enter = expandVertically(Motion.size(IntSize.VisibilityThreshold)) + fadeIn(Motion.fast()),
            exit = shrinkVertically(Motion.size(IntSize.VisibilityThreshold)) + fadeOut(Motion.fast()),
        ) {
            Row(
                Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 6.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                ClipboardPasteChip(
                    onClick = { onPasteClipboardImage?.invoke() },
                )
            }
        }
        AnimatedVisibility(
            visible = attachments.isNotEmpty(),
            enter = expandVertically(Motion.size(IntSize.VisibilityThreshold)) + fadeIn(Motion.fast()),
            exit = shrinkVertically(Motion.size(IntSize.VisibilityThreshold)) + fadeOut(Motion.fast()),
        ) {
            Row(
                Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(horizontal = 6.dp, vertical = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                attachments.forEachIndexed { index, file ->
                    key(file.id) {
                        if (file.isImage) {
                            AttachmentImageTile(
                                file = file,
                                onPreview = onPreviewAttachment?.let { preview -> { preview(file) } },
                                onRemove = { onRemoveAttachment(index) },
                            )
                        } else {
                            AttachmentFileChip(
                                file = file,
                                onRemove = { onRemoveAttachment(index) },
                            )
                        }
                    }
                }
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
                Box(
                    Modifier
                        .fillMaxWidth()
                        .heightIn(min = 44.dp)
                        .padding(horizontal = 10.dp, vertical = 10.dp),
                ) {
                    if (field.text.isEmpty()) Text(hint, style = TextStyles.body, color = colors.ink2)
                    inner()
                }
            },
        )
        Row(verticalAlignment = Alignment.CenterVertically) {
            if (onAttachPhotos != null) {
                IconAction(Icons.Outlined.Image, stringResource(R.string.attach_photos), onAttachPhotos, enabled = !sending && !addingAttachments)
            }
            IconAction(Icons.Outlined.AttachFile, stringResource(R.string.attach), onAttach, enabled = !sending && !addingAttachments)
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
            val canSend = (field.text.isNotBlank() || attachments.isNotEmpty()) && !sending && !addingAttachments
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

@Composable
private fun AttachmentStatus(adding: Boolean, messages: List<String>, onCancel: () -> Unit, onDismiss: () -> Unit) {
    val colors = Bangent.colors
    Row(Modifier.fillMaxWidth().padding(start = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(
            Modifier.weight(1f).heightIn(max = 96.dp).verticalScroll(rememberScrollState()).padding(vertical = 6.dp)
                .semantics { liveRegion = LiveRegionMode.Polite },
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            if (adding) {
                Text(stringResource(R.string.attachment_pick_pending), style = TextStyles.caption, color = colors.ink2)
            } else {
                for (message in messages) Text(message, style = TextStyles.caption, color = colors.bad)
            }
        }
        if (adding) {
            QuietButton(stringResource(R.string.attachment_pick_cancel), onClick = onCancel)
        } else {
            IconAction(Icons.Outlined.Close, stringResource(R.string.attachment_pick_dismiss), onDismiss)
        }
    }
}

@Composable
private fun ClipboardPasteChip(onClick: () -> Unit) {
    val colors = Bangent.colors
    val haptic = LocalHapticFeedback.current
    val source = remember { MutableInteractionSource() }
    val label = stringResource(R.string.paste_clipboard_image)
    Row(
        Modifier
            .heightIn(min = 44.dp)
            .clickable(source, indication = null, role = Role.Button) {
                haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                onClick()
            }
            .pressScale(source)
            .clip(Radius.pill)
            .background(colors.surface2)
            .border(1.dp, colors.hairline, Radius.pill)
            .indication(source, ripple(color = colors.ink))
            .padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Icon(
            imageVector = Icons.Outlined.ContentPaste,
            contentDescription = null,
            tint = colors.ink2,
            modifier = Modifier.size(16.dp),
        )
        Text(
            text = label,
            style = TextStyles.caption,
            color = colors.ink,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

private sealed interface PendingThumbState {
    data object Loading : PendingThumbState
    data class Ready(val bitmap: Bitmap) : PendingThumbState
    data object Failed : PendingThumbState
}

private const val ATTACHMENT_THUMB_PX = 256
private const val ATTACHMENT_PREVIEW_PX = 2048

internal object AttachmentThumbnailCache {
    private val maxKb = (Runtime.getRuntime().maxMemory() / 1024L / 16L).toInt().coerceIn(2 * 1024, 12 * 1024)
    private val cache = object : LruCache<String, Bitmap>(maxKb) {
        override fun sizeOf(key: String, value: Bitmap): Int = (value.allocationByteCount / 1024).coerceAtLeast(1)
    }

    fun get(id: String): Bitmap? = cache.get(id)

    suspend fun loadThumbnail(file: PickedFile): Bitmap? {
        cache.get(file.id)?.let { return it }
        if (file.size <= 0L || file.size > MAX_ATTACHMENT_BYTES) return null
        val decoded = runCatching {
            val bytes = file.read(0L, file.size.toInt())
            withContext(Dispatchers.Default) {
                decodeSampledBitmap(bytes, ATTACHMENT_THUMB_PX, ATTACHMENT_THUMB_PX)
            }
        }.getOrNull()
        if (decoded != null) cache.put(file.id, decoded)
        return decoded
    }

    suspend fun loadPreview(file: PickedFile): Bitmap? {
        if (file.size <= 0L || file.size > MAX_ATTACHMENT_BYTES) return cache.get(file.id)
        return runCatching {
            val bytes = file.read(0L, file.size.toInt())
            withContext(Dispatchers.Default) {
                decodeSampledBitmap(bytes, ATTACHMENT_PREVIEW_PX, ATTACHMENT_PREVIEW_PX)
            }
        }.getOrNull() ?: cache.get(file.id)
    }
}

@Composable
private fun AttachmentImageTile(
    file: PickedFile,
    onPreview: (() -> Unit)?,
    onRemove: () -> Unit,
) {
    val colors = Bangent.colors
    val haptic = LocalHapticFeedback.current
    val thumbState by produceState<PendingThumbState>(
        initialValue = AttachmentThumbnailCache.get(file.id)?.let(PendingThumbState::Ready) ?: PendingThumbState.Loading,
        key1 = file.id,
    ) {
        if (value is PendingThumbState.Loading) {
            val decoded = AttachmentThumbnailCache.loadThumbnail(file)
            value = decoded?.let(PendingThumbState::Ready) ?: PendingThumbState.Failed
        }
    }

    val previewSource = remember { MutableInteractionSource() }
    val removeSource = remember { MutableInteractionSource() }
    val previewDescription = stringResource(R.string.attachment_preview_image, file.name)
    val removeDescription = stringResource(R.string.remove_file, file.name)

    Box(Modifier.size(84.dp)) {
        Box(
            Modifier
                .align(Alignment.BottomStart)
                .size(72.dp)
                .clickable(
                    interactionSource = previewSource,
                    indication = null,
                    enabled = onPreview != null,
                    role = Role.Button,
                    onClickLabel = stringResource(R.string.reading_preview_image),
                    onClick = { onPreview?.invoke() },
                )
                .pressScale(previewSource)
                .clip(Radius.md)
                .background(colors.surface2)
                .border(1.dp, colors.hairline, Radius.md)
                .indication(previewSource, ripple(color = colors.ink))
                .semantics { contentDescription = previewDescription },
            contentAlignment = Alignment.Center,
        ) {
            when (val current = thumbState) {
                PendingThumbState.Loading -> DotLattice(size = 14.dp, color = colors.ink2, label = null)
                is PendingThumbState.Ready -> {
                    val imageBitmap = remember(current.bitmap) { current.bitmap.asImageBitmap() }
                    Image(
                        bitmap = imageBitmap,
                        contentDescription = null,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.fillMaxSize(),
                    )
                }

                PendingThumbState.Failed -> Icon(
                    imageVector = Icons.Outlined.Image,
                    contentDescription = null,
                    tint = colors.ink2,
                    modifier = Modifier.size(22.dp),
                )
            }
        }
        Box(
            Modifier
                .align(Alignment.TopEnd)
                .size(44.dp)
                .clickable(
                    interactionSource = removeSource,
                    indication = null,
                    role = Role.Button,
                    onClick = {
                        haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                        onRemove()
                    },
                )
                .pressScale(removeSource)
                .semantics { contentDescription = removeDescription },
            contentAlignment = Alignment.TopEnd,
        ) {
            Box(
                Modifier
                    .padding(top = 4.dp, end = 4.dp)
                    .size(24.dp)
                    .clip(CircleShape)
                    .background(colors.surface)
                    .border(1.dp, colors.hairline, CircleShape)
                    .indication(removeSource, ripple(color = colors.ink)),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    imageVector = Icons.Outlined.Close,
                    contentDescription = null,
                    tint = colors.ink,
                    modifier = Modifier.size(14.dp),
                )
            }
        }
    }
}

@Composable
internal fun PendingAttachmentPreviewDialog(file: PickedFile, onDismiss: () -> Unit) {
    val state by produceState<PendingThumbState>(
        initialValue = AttachmentThumbnailCache.get(file.id)?.let(PendingThumbState::Ready) ?: PendingThumbState.Loading,
        key1 = file.id,
    ) {
        val decoded = AttachmentThumbnailCache.loadPreview(file)
        value = decoded?.let(PendingThumbState::Ready) ?: PendingThumbState.Failed
    }
    BitmapPreviewDialog(
        bitmap = (state as? PendingThumbState.Ready)?.bitmap,
        loading = state is PendingThumbState.Loading,
        contentDescription = stringResource(R.string.attachment_preview_image, file.name),
        onDismiss = onDismiss,
        key = file.id,
    )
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
private fun AttachmentFileChip(file: PickedFile, onRemove: () -> Unit) {
    val colors = Bangent.colors
    val typeLabel = remember(file.name, file.mediaType) { attachmentTypeLabel(file.name, file.mediaType) }
    val sizeLabel = remember(file.size) { formatAttachmentSize(file.size) }
    Row(
        Modifier
            .widthIn(min = 148.dp, max = 236.dp)
            .heightIn(min = 56.dp)
            .clip(Radius.md)
            .background(colors.surface2)
            .border(1.dp, colors.hairline, Radius.md)
            .padding(start = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Icon(
            imageVector = Icons.Outlined.Description,
            contentDescription = null,
            tint = colors.ink2,
            modifier = Modifier.size(18.dp),
        )
        Column(
            Modifier
                .weight(1f, fill = false)
                .padding(vertical = 8.dp),
        ) {
            Text(file.name, style = TextStyles.caption, color = colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text("$typeLabel · $sizeLabel", style = TextStyles.mono, color = colors.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis)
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
