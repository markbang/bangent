package dev.bangent.app.ui.chat

import android.graphics.Bitmap
import android.util.Base64
import android.util.LruCache
import androidx.compose.animation.core.animateFloatAsState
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
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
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
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import dev.bangent.app.R
import dev.bangent.app.data.Block
import dev.bangent.app.data.DiffLineKind
import dev.bangent.app.data.MAX_DIFF_PREVIEW_LINES
import dev.bangent.app.data.MessageStep
import dev.bangent.app.data.NoteKind
import dev.bangent.app.data.StepStatus
import dev.bangent.app.data.SummaryKind
import dev.bangent.app.data.TextMatchRange
import dev.bangent.app.data.ThinkingStep
import dev.bangent.app.data.ToolOutput
import dev.bangent.app.data.ToolStep
import dev.bangent.app.data.TraceItem
import dev.bangent.app.data.TraceLabels
import dev.bangent.app.data.TranscriptSearchMatch
import dev.bangent.app.data.TranscriptSearchSource
import dev.bangent.app.data.TurnMetrics
import dev.bangent.app.data.UserImage
import dev.bangent.app.data.diffStats
import dev.bangent.app.data.firstLine
import dev.bangent.app.data.formatCost
import dev.bangent.app.data.formatDuration
import dev.bangent.app.data.formatTokens
import dev.bangent.app.data.parseDiff
import dev.bangent.app.data.string
import dev.bangent.app.data.traceStats
import dev.bangent.app.data.traceSummary
import dev.bangent.app.ui.components.BitmapPreviewDialog
import dev.bangent.app.ui.components.CopyActionButton
import dev.bangent.app.ui.components.DotLattice
import dev.bangent.app.ui.components.MarkdownText
import dev.bangent.app.ui.components.QuietButton
import dev.bangent.app.ui.components.Reveal
import dev.bangent.app.ui.components.decodeSampledBitmap
import dev.bangent.app.ui.components.highlightSearchMatches
import dev.bangent.app.ui.components.pressScale
import dev.bangent.app.ui.theme.Bangent
import dev.bangent.app.ui.theme.Motion
import dev.bangent.app.ui.theme.Radius
import dev.bangent.app.ui.theme.TextStyles
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import java.security.MessageDigest

@Immutable
data class TranscriptSearchHighlight(
    val query: String = "",
    val activeMatch: TranscriptSearchMatch? = null,
    val activeAssistantOccurrence: Int? = null,
) {
    val isActive: Boolean get() = query.isNotBlank()
}

/** One row of the conversation. `pending` marks the trailing trace of a reply that is still coming. */
@Composable
fun TranscriptBlock(
    block: Block,
    pending: Boolean,
    traceEpoch: String?,
    actions: ChatActions,
    onPreviewImage: (UserImage) -> Unit = {},
    searchHighlight: TranscriptSearchHighlight = TranscriptSearchHighlight(),
    onTraceLoaded: (Map<Long, List<JsonObject>>) -> Unit = {},
    onToolOutputLoaded: (String, ToolOutput) -> Unit = { _, _ -> },
) {
    val colors = Bangent.colors
    when (block) {
        is Block.User -> UserPrompt(block, onPreviewImage, searchHighlight)
        is Block.Text -> AssistantReply(block, searchHighlight)
        is Block.Trace -> TurnTrace(
            block = block,
            pending = pending,
            epoch = traceEpoch,
            actions = actions,
            searchHighlight = searchHighlight,
            onTraceLoaded = onTraceLoaded,
            onToolOutputLoaded = onToolOutputLoaded,
        )
        is Block.Bash -> BashRun(block, searchHighlight)
        is Block.Summary -> {
            val activeForBlock = searchHighlight.activeMatch?.takeIf { it.blockId == block.id }
            val body = remember(block.text, searchHighlight.query, activeForBlock, colors) {
                highlightSearchMatches(
                    text = block.text,
                    query = searchHighlight.query,
                    colors = colors,
                    activeRange = activeForBlock?.takeIf { it.slot == "summary" }?.range,
                )
            }
            Folded(
                label = stringResource(if (block.kind == SummaryKind.Compacted) R.string.transcript_compacted else R.string.transcript_branch),
                forceExpandKey = activeForBlock?.takeIf { it.expand.expandSummary }?.id,
            ) { MonoPanel(body) }
        }

        is Block.Note -> {
            val noteText = when {
                block.kind == NoteKind.Stopped -> stringResource(R.string.transcript_stopped)
                block.text.isBlank() -> stringResource(R.string.transcript_error)
                else -> block.text
            }
            val activeForBlock = searchHighlight.activeMatch?.takeIf { it.blockId == block.id && it.slot == "note" }
            val styled = remember(noteText, searchHighlight.query, activeForBlock, colors) {
                highlightSearchMatches(
                    text = noteText,
                    query = searchHighlight.query,
                    colors = colors,
                    activeRange = activeForBlock?.range,
                )
            }
            Text(
                styled,
                style = TextStyles.caption,
                color = if (block.kind == NoteKind.Error) colors.bad else colors.ink2,
            )
        }

        is Block.Metrics -> TurnMetricsLine(block.metrics)
    }
}

@Composable
private fun AssistantReply(block: Block.Text, searchHighlight: TranscriptSearchHighlight) {
    val active = searchHighlight.activeMatch?.takeIf { it.blockId == block.id && it.expand.stepId == null }
    val activeCode = active?.takeIf {
        it.source == TranscriptSearchSource.Code || it.source == TranscriptSearchSource.Diff
    }
    Column(Modifier.fillMaxWidth()) {
        SelectionContainer {
            MarkdownText(
                text = block.text,
                searchQuery = searchHighlight.query,
                activeProseOccurrence = if (active?.source == TranscriptSearchSource.Assistant) {
                    searchHighlight.activeAssistantOccurrence
                } else {
                    null
                },
                activeCodeBlockIndex = activeCode?.expand?.codeBlockIndex,
                activeCodeOccurrence = activeCode?.occurrence,
            )
        }
        if (!block.streaming && block.text.isNotBlank()) {
            CopyActionButton(
                textToCopy = block.text,
                copyDescription = stringResource(R.string.reading_copy_message),
                copiedDescription = stringResource(R.string.reading_copied),
            )
        }
    }
}

/** The human's words, exactly as written, in a soft content-width tint. */
@Composable
private fun UserPrompt(
    block: Block.User,
    onPreviewImage: (UserImage) -> Unit,
    searchHighlight: TranscriptSearchHighlight,
) {
    val colors = Bangent.colors
    val width = LocalConfiguration.current.screenWidthDp.dp
    val maxBubbleWidth = if (block.text.isNotBlank()) {
        minOf(width * 0.82f, (width - 80.dp).coerceAtLeast(180.dp), 560.dp)
    } else {
        minOf(width * 0.85f, 560.dp)
    }
    Row(
        Modifier.fillMaxWidth().padding(top = 8.dp),
        horizontalArrangement = Arrangement.End,
        verticalAlignment = Alignment.Bottom,
    ) {
        if (block.text.isNotBlank()) {
            CopyActionButton(
                textToCopy = block.text,
                copyDescription = stringResource(R.string.reading_copy_prompt),
                copiedDescription = stringResource(R.string.reading_copied),
            )
        }
        Column(
            Modifier
                .widthIn(max = maxBubbleWidth)
                .background(colors.surface2, UserShape)
                .padding(horizontal = 14.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            if (block.text.isNotBlank()) {
                val activeRange = searchHighlight.activeMatch
                    ?.takeIf { it.blockId == block.id && it.slot == "user" }
                    ?.range
                val styled = remember(block.text, searchHighlight.query, activeRange, colors) {
                    highlightSearchMatches(block.text, searchHighlight.query, colors, activeRange = activeRange)
                }
                SelectionContainer { Text(styled, style = TextStyles.body, color = colors.ink) }
            }
            UserImages(block.images, onPreview = onPreviewImage)
        }
    }
}

private sealed interface ThumbnailState {
    data object Loading : ThumbnailState
    data class Ready(val bitmap: Bitmap) : ThumbnailState
    data object Failed : ThumbnailState
}

/** Attached pictures: decoded asynchronously on Dispatchers.Default with a process-wide LruCache and fixed-size placeholder. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun UserImages(images: List<UserImage>, onPreview: (UserImage) -> Unit) {
    if (images.isEmpty()) return
    val colors = Bangent.colors
    val keys = remember(images) { images.map { ThumbnailCache.key(it.data) } }
    val states by produceState<List<ThumbnailState>>(
        initialValue = keys.map { key -> ThumbnailCache.get(key)?.let(ThumbnailState::Ready) ?: ThumbnailState.Loading },
        key1 = keys,
    ) {
        val current = keys.map { key ->
            ThumbnailCache.get(key)?.let(ThumbnailState::Ready) ?: ThumbnailState.Loading
        }.toMutableList()
        value = current.toList()
        for (index in images.indices) {
            if (current[index] is ThumbnailState.Loading) {
                val decoded = withContext(Dispatchers.Default) {
                    ThumbnailCache.decode(keys[index], images[index].data)
                }
                current[index] = decoded?.let(ThumbnailState::Ready) ?: ThumbnailState.Failed
                value = current.toList()
            }
        }
    }
    if (states.all { it is ThumbnailState.Failed }) {
        Text(pluralStringResource(R.plurals.images, images.size, images.size), style = TextStyles.caption, color = colors.ink2)
        return
    }
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        states.forEachIndexed { index, state ->
            when (state) {
                ThumbnailState.Loading -> Box(
                    Modifier
                        .size(width = THUMB_BOX_WIDTH, height = THUMB_BOX_HEIGHT)
                        .clip(Radius.md)
                        .background(colors.surface)
                        .border(1.dp, colors.hairline, Radius.md),
                )

                is ThumbnailState.Ready -> {
                    val imageBitmap = remember(state.bitmap) { state.bitmap.asImageBitmap() }
                    val source = remember { MutableInteractionSource() }
                    val previewAction = stringResource(R.string.reading_preview_image)
                    Image(
                        bitmap = imageBitmap,
                        contentDescription = stringResource(R.string.reading_image_attachment, index + 1),
                        contentScale = ContentScale.Crop,
                        modifier = Modifier
                            .size(width = THUMB_BOX_WIDTH, height = THUMB_BOX_HEIGHT)
                            .clickable(
                                interactionSource = source,
                                indication = null,
                                role = Role.Button,
                                onClickLabel = previewAction,
                                onClick = { onPreview(images[index]) },
                            )
                            .pressScale(source)
                            .clip(Radius.md)
                            .indication(source, ripple(color = colors.ink)),
                    )
                }

                ThumbnailState.Failed -> Unit
            }
        }
    }
}

private val THUMB_BOX_WIDTH = 160.dp
private val THUMB_BOX_HEIGHT = 120.dp
private const val THUMB_WIDTH = 512
private const val THUMB_HEIGHT = 384
private const val PREVIEW_MAX_DIMENSION = 2048

private object ThumbnailCache {
    private val maxKb = (Runtime.getRuntime().maxMemory() / 1024L / 8L).toInt().coerceIn(4 * 1024, 16 * 1024)
    private val cache = object : LruCache<String, Bitmap>(maxKb) {
        override fun sizeOf(key: String, value: Bitmap): Int = (value.allocationByteCount / 1024).coerceAtLeast(1)
    }

    fun key(data: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(data.toByteArray(Charsets.UTF_8))
        val hex = CharArray(digest.size * 2)
        val chars = "0123456789abcdef"
        for (i in digest.indices) {
            val v = digest[i].toInt() and 0xFF
            hex[i * 2] = chars[v ushr 4]
            hex[i * 2 + 1] = chars[v and 0x0F]
        }
        return String(hex)
    }

    fun get(key: String): Bitmap? = cache.get(key)

    fun decode(key: String, data: String): Bitmap? {
        cache.get(key)?.let { return it }
        return decodeImage(data, THUMB_WIDTH, THUMB_HEIGHT)?.also { cache.put(key, it) }
    }
}

/** Decodes a base64 image sampled down to fit within [maxWidth] × [maxHeight]. */
private fun decodeImage(data: String, maxWidth: Int, maxHeight: Int): Bitmap? = runCatching {
    val bytes = Base64.decode(data, Base64.DEFAULT)
    decodeSampledBitmap(bytes, maxWidth, maxHeight)
}.getOrNull()

/** Fullscreen preview for an attached user image, with pinch-to-zoom and >=44dp close action. */
@Composable
internal fun ImagePreviewDialog(image: UserImage, onDismiss: () -> Unit) {
    val key = remember(image.data) { ThumbnailCache.key(image.data) }
    val state by produceState<ThumbnailState>(
        initialValue = ThumbnailCache.get(key)?.let(ThumbnailState::Ready) ?: ThumbnailState.Loading,
        key1 = key,
    ) {
        val decoded = withContext(Dispatchers.Default) {
            decodeImage(image.data, PREVIEW_MAX_DIMENSION, PREVIEW_MAX_DIMENSION)
        }
        value = decoded?.let(ThumbnailState::Ready)
            ?: ThumbnailCache.get(key)?.let(ThumbnailState::Ready)
            ?: ThumbnailState.Failed
    }
    BitmapPreviewDialog(
        bitmap = (state as? ThumbnailState.Ready)?.bitmap,
        loading = state is ThumbnailState.Loading,
        contentDescription = stringResource(R.string.reading_preview_image),
        onDismiss = onDismiss,
        key = key,
    )
}

private val UserShape = RoundedCornerShape(topStart = 12.dp, topEnd = 12.dp, bottomEnd = 6.dp, bottomStart = 12.dp)

@Composable
private fun traceLabels(): TraceLabels {
    val thought = stringResource(R.string.trace_thought)
    val thinking = stringResource(R.string.trace_thinking)
    val configuration = LocalConfiguration.current
    val resources = LocalContext.current.resources
    return remember(thought, thinking, configuration) {
        TraceLabels(
            thought = thought,
            thinking = thinking,
            calls = { resources.getQuantityString(R.plurals.trace_calls, it, it) },
            messages = { resources.getQuantityString(R.plurals.trace_messages, it, it) },
        )
    }
}

/** Everything Pi did before its reply, folded into one quiet line until asked for. */
@Composable
private fun TurnTrace(
    block: Block.Trace,
    pending: Boolean,
    epoch: String?,
    actions: ChatActions,
    searchHighlight: TranscriptSearchHighlight,
    onTraceLoaded: (Map<Long, List<JsonObject>>) -> Unit,
    onToolOutputLoaded: (String, ToolOutput) -> Unit,
) {
    val colors = Bangent.colors
    val stats = remember(block.items) { traceStats(block.items) }
    val live = stats.running || pending
    val summary = traceSummary(stats, block.items, pending, traceLabels())
    val range = block.range
    var open by rememberSaveable { mutableStateOf(false) }
    var details by remember(epoch, range) { mutableStateOf<Map<Long, List<JsonObject>>?>(null) }
    var failed by remember(epoch, range) { mutableStateOf(false) }
    val activeForBlock = searchHighlight.activeMatch?.takeIf { it.blockId == block.id }
    LaunchedEffect(activeForBlock?.id) {
        if (activeForBlock?.expand?.expandTrace == true && !open) {
            open = true
        }
    }
    LaunchedEffect(open, epoch, range) {
        if (open && epoch != null && range != null && details == null) {
            failed = false
            val loaded = actions.loadTrace(epoch, range)
            details = loaded
            failed = loaded == null
            if (loaded != null) onTraceLoaded(loaded)
        }
    }
    Column(Modifier.fillMaxWidth()) {
        DisclosureRow(open = open, onToggle = { open = !open }) {
            if (live) {
                DotLattice(size = 14.dp, color = colors.ink2, label = null, modifier = Modifier.padding(end = 8.dp))
            }
            Text(
                buildAnnotatedString {
                    append(summary)
                    if (stats.failures > 0) {
                        withStyle(SpanStyle(color = colors.bad)) {
                            append(" · ")
                            append(pluralStringResource(R.plurals.trace_failed, stats.failures, stats.failures))
                        }
                    }
                },
                style = TextStyles.caption,
                color = if (live) colors.ink else colors.ink2,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false),
            )
        }
        Reveal(open) {
            Column(Modifier.fillMaxWidth().rail().padding(start = 12.dp, bottom = 4.dp)) {
                val loaded = details
                val items = remember(block, loaded) {
                    if (loaded == null) block.items else block.expand(loaded)
                }
                val single = items.singleOrNull()
                when {
                    range != null && loaded == null -> if (failed) {
                        Text(stringResource(R.string.trace_details_unavailable), style = TextStyles.caption, color = colors.bad)
                    } else {
                        DotLattice(size = 14.dp, color = colors.ink2, label = stringResource(R.string.working))
                    }
                    single is TraceItem.Thinking -> if (single.step.text.isNotEmpty()) {
                        ThoughtBody(
                            text = single.step.text,
                            searchQuery = searchHighlight.query,
                            activeRange = activeForBlock?.takeIf { it.slot == "thinking:${single.step.id}" }?.range,
                        )
                    } else {
                        DotLattice(size = 14.dp, color = colors.ink2, label = stringResource(R.string.trace_thinking))
                    }
                    single is TraceItem.Message -> {
                        val activeForStep = activeForBlock?.takeIf { it.expand.stepId == single.step.id }
                        val activeCode = activeForStep?.takeIf {
                            it.source == TranscriptSearchSource.Code || it.source == TranscriptSearchSource.Diff
                        }
                        MarkdownText(
                            text = single.step.text,
                            searchQuery = searchHighlight.query,
                            activeProseOccurrence = if (activeForStep?.source == TranscriptSearchSource.Assistant) {
                                searchHighlight.activeAssistantOccurrence
                            } else {
                                null
                            },
                            activeCodeBlockIndex = activeCode?.expand?.codeBlockIndex,
                            activeCodeOccurrence = activeCode?.occurrence,
                        )
                    }
                    else -> items.forEach { item ->
                        key(item.id) {
                            when (item) {
                                is TraceItem.Thinking -> ThinkingStepRow(block.id, item.step, searchHighlight)
                                is TraceItem.Message -> MessageStepRow(block.id, item.step, searchHighlight)
                                is TraceItem.Tool -> ToolStepRow(
                                    blockId = block.id,
                                    step = item.step,
                                    loadResult = actions::loadToolResult,
                                    searchHighlight = searchHighlight,
                                    onToolOutputLoaded = onToolOutputLoaded,
                                )
                                is TraceItem.Deferred -> Unit
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ToolStepRow(
    blockId: String,
    step: ToolStep,
    loadResult: suspend (String) -> ToolOutput?,
    searchHighlight: TranscriptSearchHighlight,
    onToolOutputLoaded: (String, ToolOutput) -> Unit,
) {
    val colors = Bangent.colors
    var open by rememberSaveable(step.key) { mutableStateOf(false) }
    var fetched by remember(step.key, step.id) { mutableStateOf<ToolOutput?>(null) }
    var failed by remember(step.key, step.id) { mutableStateOf(false) }
    val activeForStep = searchHighlight.activeMatch?.takeIf {
        it.blockId == blockId && it.expand.stepId == step.id
    }
    LaunchedEffect(activeForStep?.id) {
        if (activeForStep?.expand?.expandStep == true && !open) {
            open = true
        }
    }
    val output = step.output ?: fetched?.text
    val diff = step.diff ?: fetched?.diff
    val hasInline = step.output != null || (step.diff != null && step.status == StepStatus.Done)
    val deferred = step.outputDeferred && !step.live && step.id.isNotEmpty()
    val needsFetch = open && deferred && !hasInline && fetched == null && !failed
    val expandable = hasInline || deferred || output != null || (diff != null && step.status == StepStatus.Done)
    LaunchedEffect(needsFetch, step.id) {
        if (needsFetch) {
            val loaded = loadResult(step.id)
            if (loaded == null) {
                failed = true
            } else {
                fetched = loaded
                onToolOutputLoaded(step.id, loaded)
            }
        }
    }
    val statusLabel = stringResource(
        when (step.status) {
            StepStatus.Done -> R.string.trace_status_done
            StepStatus.Failed -> R.string.trace_status_failed
            else -> R.string.trace_status_running
        },
    )
    val source = remember { MutableInteractionSource() }
    Column(Modifier.fillMaxWidth()) {
        Row(
            Modifier
                .fillMaxWidth()
                .heightIn(min = 44.dp)
                .then(
                    if (expandable) {
                        Modifier
                            .clickable(interactionSource = source, indication = null, role = Role.Button) { open = !open }
                            .pressScale(source)
                            .clip(Radius.sm)
                            .indication(source, ripple(color = colors.ink))
                    } else {
                        Modifier
                    },
                )
                .semantics { stateDescription = statusLabel },
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Box(Modifier.size(16.dp), contentAlignment = Alignment.Center) {
                when (step.status) {
                    StepStatus.Running, StepStatus.Streaming -> DotLattice(size = 14.dp, color = colors.ink2, label = null)
                    StepStatus.Done -> Icon(Icons.Outlined.Check, null, tint = colors.ink2, modifier = Modifier.size(16.dp))
                    StepStatus.Failed -> Icon(Icons.Outlined.Close, null, tint = colors.bad, modifier = Modifier.size(16.dp))
                }
            }
            val headerText = remember(step.name, step.target, searchHighlight.query, activeForStep, colors) {
                val base = buildAnnotatedString {
                    withStyle(SpanStyle(color = colors.ink)) { append(step.name) }
                    step.target?.let { withStyle(SpanStyle(color = colors.ink2)) { append(" "); append(it) } }
                }
                val activeRange = when (activeForStep?.slot) {
                    "tool-name:${step.id}" -> activeForStep.range
                    "tool-target:${step.id}" -> TextMatchRange(
                        start = activeForStep.range.start + step.name.length + 1,
                        endExclusive = activeForStep.range.endExclusive + step.name.length + 1,
                    )
                    else -> null
                }
                highlightSearchMatches(base, searchHighlight.query, colors, activeRange = activeRange)
            }
            Text(
                headerText,
                style = TextStyles.mono,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            val stats = remember(diff, step.status) { diffStats(diff?.takeIf { step.status == StepStatus.Done }) }
            stats?.let { diffCount ->
                Text(
                    buildAnnotatedString {
                        if (diffCount.added > 0) withStyle(SpanStyle(color = colors.ok)) { append("+${diffCount.added}") }
                        if (diffCount.added > 0 && diffCount.removed > 0) append(" ")
                        if (diffCount.removed > 0) withStyle(SpanStyle(color = colors.bad)) { append("−${diffCount.removed}") }
                    },
                    style = TextStyles.mono,
                )
            }
            step.durationMs?.let { Text(formatDuration(it), style = TextStyles.mono, color = colors.ink2) }
        }
        Reveal(open) {
            Box(Modifier.padding(start = 24.dp, bottom = 8.dp)) {
                val command = step.args.string("command")?.takeIf { it.isNotBlank() }
                when {
                    diff != null && step.status == StepStatus.Done -> DiffPanel(
                        patch = diff,
                        searchQuery = searchHighlight.query,
                        activeRange = activeForStep?.takeIf { it.slot == "tool-diff:${step.id}" }?.range,
                        forceExpandKey = activeForStep?.takeIf { it.expand.expandDiff }?.id,
                    )
                    output != null -> {
                        val prefix = command?.let { "$ $it\n" }.orEmpty()
                        val fullText = prefix + output
                        val activeRange = activeForStep
                            ?.takeIf { it.slot == "tool-output:${step.id}" }
                            ?.range
                            ?.let { TextMatchRange(it.start + prefix.length, it.endExclusive + prefix.length) }
                        val styledOutput = remember(fullText, searchHighlight.query, activeRange, colors) {
                            highlightSearchMatches(fullText, searchHighlight.query, colors, activeRange = activeRange)
                        }
                        MonoPanel(
                            styledOutput,
                            color = if (step.status == StepStatus.Failed) colors.bad else colors.ink,
                        )
                    }
                    failed -> Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(
                            stringResource(R.string.trace_output_unavailable),
                            style = TextStyles.caption,
                            color = colors.bad,
                            modifier = Modifier.weight(1f, fill = false),
                        )
                        QuietButton(stringResource(R.string.retry), onClick = { failed = false })
                    }
                    fetched != null -> {
                        if (command != null) MonoPanel("$ $command")
                    }
                    else -> DotLattice(size = 14.dp, color = colors.ink2, label = null)
                }
            }
        }
    }
}

@Composable
private fun ThinkingStepRow(
    blockId: String,
    step: ThinkingStep,
    searchHighlight: TranscriptSearchHighlight,
) {
    val colors = Bangent.colors
    var open by rememberSaveable(step.id) { mutableStateOf(false) }
    val activeForStep = searchHighlight.activeMatch?.takeIf {
        it.blockId == blockId && it.expand.stepId == step.id
    }
    LaunchedEffect(activeForStep?.id) {
        if (activeForStep?.expand?.expandStep == true && !open) {
            open = true
        }
    }
    Column(Modifier.fillMaxWidth()) {
        DisclosureRow(open = open, onToggle = { open = !open }) {
            Box(Modifier.size(16.dp), contentAlignment = Alignment.Center) {
                if (step.streaming) DotLattice(size = 14.dp, color = colors.ink2, label = null)
                else Box(Modifier.size(6.dp).background(colors.ink2, CircleShape))
            }
            Text(
                stringResource(if (step.streaming) R.string.trace_thinking else R.string.trace_thought),
                style = TextStyles.caption,
                color = colors.ink,
                modifier = Modifier.padding(start = 8.dp, end = 8.dp),
            )
            Text(firstLine(step.text), style = TextStyles.caption, color = colors.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        }
        Reveal(open) {
            Box(Modifier.padding(start = 24.dp, bottom = 8.dp)) {
                ThoughtBody(
                    text = step.text,
                    searchQuery = searchHighlight.query,
                    activeRange = activeForStep?.takeIf { it.slot == "thinking:${step.id}" }?.range,
                )
            }
        }
    }
}

@Composable
private fun MessageStepRow(
    blockId: String,
    step: MessageStep,
    searchHighlight: TranscriptSearchHighlight,
) {
    val colors = Bangent.colors
    var open by rememberSaveable(step.id) { mutableStateOf(false) }
    val activeForStep = searchHighlight.activeMatch?.takeIf {
        it.blockId == blockId && it.expand.stepId == step.id
    }
    LaunchedEffect(activeForStep?.id) {
        if (activeForStep?.expand?.expandStep == true && !open) {
            open = true
        }
    }
    Column(Modifier.fillMaxWidth()) {
        DisclosureRow(open = open, onToggle = { open = !open }) {
            Box(Modifier.size(16.dp), contentAlignment = Alignment.Center) {
                Box(
                    Modifier.size(6.dp).drawBehind {
                        drawCircle(colors.ink2, radius = size.minDimension / 2 - 0.5.dp.toPx(), style = Stroke(1.dp.toPx()))
                    },
                )
            }
            Text(stringResource(R.string.trace_message), style = TextStyles.caption, color = colors.ink, modifier = Modifier.padding(start = 8.dp, end = 8.dp))
            Text(firstLine(step.text), style = TextStyles.caption, color = colors.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        }
        Reveal(open) {
            Box(Modifier.padding(start = 24.dp, bottom = 8.dp)) {
                val activeCode = activeForStep?.takeIf {
                    it.source == TranscriptSearchSource.Code || it.source == TranscriptSearchSource.Diff
                }
                MarkdownText(
                    text = step.text,
                    searchQuery = searchHighlight.query,
                    activeProseOccurrence = if (activeForStep?.source == TranscriptSearchSource.Assistant) {
                        searchHighlight.activeAssistantOccurrence
                    } else {
                        null
                    },
                    activeCodeBlockIndex = activeCode?.expand?.codeBlockIndex,
                    activeCodeOccurrence = activeCode?.occurrence,
                )
            }
        }
    }
}

@Composable
private fun ThoughtBody(
    text: String,
    searchQuery: String = "",
    activeRange: TextMatchRange? = null,
) {
    val colors = Bangent.colors
    val styled = remember(text, searchQuery, activeRange, colors) {
        highlightSearchMatches(text, searchQuery, colors, activeRange = activeRange)
    }
    Text(
        styled,
        style = TextStyles.caption,
        color = colors.ink2,
        modifier = Modifier.heightIn(max = 360.dp).verticalScroll(rememberScrollState()),
    )
}

/** A `!` command and what it printed, as a terminal would show it. */
@Composable
private fun BashRun(block: Block.Bash, searchHighlight: TranscriptSearchHighlight) {
    val colors = Bangent.colors
    val activeForBlock = searchHighlight.activeMatch?.takeIf { it.blockId == block.id }
    val trimmedOutput = block.output.trimEnd('\n')
    val fullText = buildString {
        append("$ ").append(block.command)
        if (trimmedOutput.isNotEmpty()) append('\n').append(trimmedOutput)
    }
    val activeRange = when (activeForBlock?.slot) {
        "bash-command" -> TextMatchRange(
            start = activeForBlock.range.start + 2,
            endExclusive = activeForBlock.range.endExclusive + 2,
        )
        "bash-output" -> {
            val offset = 2 + block.command.length + 1
            TextMatchRange(
                start = activeForBlock.range.start + offset,
                endExclusive = activeForBlock.range.endExclusive + offset,
            )
        }
        else -> null
    }
    val styled = remember(fullText, searchHighlight.query, activeRange, colors) {
        highlightSearchMatches(fullText, searchHighlight.query, colors, activeRange = activeRange)
    }
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        MonoPanel(styled)
        when {
            block.running -> DotLattice(size = 14.dp, color = colors.ink2, label = null)
            block.cancelled -> Text(stringResource(R.string.transcript_cancelled), style = TextStyles.caption, color = colors.bad)
            block.exitCode != null && block.exitCode != 0 ->
                Text(stringResource(R.string.transcript_exit, block.exitCode), style = TextStyles.caption, color = colors.bad)
        }
    }
}

/** A finished turn's one quiet line: elapsed time, tokens, and cost when known. */
@Composable
private fun TurnMetricsLine(metrics: TurnMetrics) {
    val tokens = metrics.tokens?.let { stringResource(R.string.tokens, formatTokens(it)) }
    val parts = listOfNotNull(
        metrics.durationMs?.let(::formatDuration),
        tokens,
        metrics.cost?.takeIf { it > 0 }?.let(::formatCost),
    )
    Text(parts.joinToString(" · "), style = TextStyles.mono, color = Bangent.colors.ink2)
}

@Composable
private fun Folded(
    label: String,
    forceExpandKey: String? = null,
    content: @Composable () -> Unit,
) {
    var open by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(forceExpandKey) {
        if (forceExpandKey != null && !open) {
            open = true
        }
    }
    Column(Modifier.fillMaxWidth()) {
        DisclosureRow(open = open, onToggle = { open = !open }) {
            Text(label, style = TextStyles.caption, color = Bangent.colors.ink2, modifier = Modifier.weight(1f, fill = false))
        }
        Reveal(open) { content() }
    }
}

/** An edit's unified diff, keeping its signs and their colours, cached and truncated when huge. */
@Composable
private fun DiffPanel(
    patch: String,
    searchQuery: String = "",
    activeRange: TextMatchRange? = null,
    forceExpandKey: String? = null,
) {
    val colors = Bangent.colors
    var expanded by rememberSaveable(patch.hashCode(), patch.length) { mutableStateOf(false) }
    LaunchedEffect(forceExpandKey) {
        if (forceExpandKey != null && !expanded) {
            expanded = true
        }
    }
    val parsed = remember(patch, expanded) {
        parseDiff(patch, maxLines = if (expanded) null else MAX_DIFF_PREVIEW_LINES)
    }
    val styled = remember(parsed, colors.ink, colors.ink2, colors.ok, colors.bad) {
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
    val highlighted = remember(styled, searchQuery, activeRange, colors) {
        highlightSearchMatches(styled, searchQuery, colors, activeRange = activeRange)
    }
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        MonoPanel(highlighted)
        if (parsed.truncated || (expanded && parsed.totalLines > MAX_DIFF_PREVIEW_LINES)) {
            Row(
                Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                if (parsed.truncated) {
                    Text(
                        stringResource(R.string.diff_truncated, parsed.lines.size, parsed.totalLines),
                        style = TextStyles.caption,
                        color = colors.ink2,
                        modifier = Modifier.weight(1f),
                    )
                } else {
                    Box(Modifier.weight(1f))
                }
                QuietButton(
                    text = stringResource(if (expanded) R.string.collapse else R.string.diff_show_all),
                    onClick = { expanded = !expanded },
                )
            }
        }
    }
}

/** Code and tool output: mono, scrolling inside itself so the page never moves sideways. */
@Composable
fun MonoPanel(text: String, modifier: Modifier = Modifier, color: Color = Bangent.colors.ink) {
    MonoPanel(AnnotatedString(text), modifier, color)
}

@Composable
private fun MonoPanel(text: AnnotatedString, modifier: Modifier = Modifier, color: Color = Bangent.colors.ink) {
    val colors = Bangent.colors
    Box(
        modifier
            .fillMaxWidth()
            .background(colors.surface2, Radius.md)
            .heightIn(max = 320.dp)
            .verticalScroll(rememberScrollState()),
    ) {
        SelectionContainer {
            Text(
                text,
                style = TextStyles.mono,
                color = color,
                softWrap = false,
                modifier = Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 12.dp, vertical = 10.dp),
            )
        }
    }
}

/** A full-width row that opens and closes what follows it, with a chevron that turns. */
@Composable
private fun DisclosureRow(open: Boolean, onToggle: () -> Unit, content: @Composable RowScope.() -> Unit) {
    val colors = Bangent.colors
    val expand = stringResource(R.string.expand)
    val collapse = stringResource(R.string.collapse)
    val turn by animateFloatAsState(if (open) 180f else 0f, Motion.fast(), label = "chevron")
    val source = remember { MutableInteractionSource() }
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 44.dp)
            .clickable(interactionSource = source, indication = null, role = Role.Button, onClick = onToggle)
            .pressScale(source)
            .clip(Radius.sm)
            .indication(source, ripple(color = colors.ink))
            .semantics { contentDescription = if (open) collapse else expand },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        content()
        Icon(
            Icons.Outlined.KeyboardArrowDown,
            contentDescription = null,
            tint = colors.ink2,
            modifier = Modifier.padding(start = 4.dp).size(16.dp).rotate(turn),
        )
    }
}

/** A single hairline on the leading edge, tying expanded steps to their summary. */
@Composable
private fun Modifier.rail(): Modifier {
    val color = Bangent.colors.hairline
    return this.padding(start = 7.dp).drawBehind {
        drawLine(color, Offset(0f, 0f), Offset(0f, size.height), strokeWidth = 1.dp.toPx())
    }
}
