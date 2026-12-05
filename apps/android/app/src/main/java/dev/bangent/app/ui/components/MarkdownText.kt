package dev.bangent.app.ui.components

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.togetherWith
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
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.DisableSelection
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import dev.bangent.app.R
import dev.bangent.app.data.DiffLineKind
import dev.bangent.app.data.TextMatchRange
import dev.bangent.app.data.findMatchRanges
import dev.bangent.app.data.parseDiff
import dev.bangent.app.ui.theme.Bangent
import dev.bangent.app.ui.theme.BangentColors
import dev.bangent.app.ui.theme.GeistMono
import dev.bangent.app.ui.theme.Motion
import dev.bangent.app.ui.theme.Radius
import dev.bangent.app.ui.theme.TextStyles
import kotlinx.coroutines.delay

private sealed interface RenderedBlock {
    data class Prose(val text: AnnotatedString) : RenderedBlock
    data class Code(val language: String, val code: String) : RenderedBlock
    data class Table(
        val headers: List<AnnotatedString>,
        val alignments: List<TableAlign>,
        val rows: List<List<AnnotatedString>>,
    ) : RenderedBlock
}

private data class RenderedMarkdown(
    val blocks: List<RenderedBlock>,
    val unknownPaths: List<String>,
)

/**
 * Applies restrained, high-contrast shared-token highlights to all case-insensitive occurrences of
 * [query] inside [source], distinguishing the focused [activeOccurrence] (or [activeRange]) with
 * solid `iris` / `onIris` while keeping other matches softly tinted with translucent `iris`.
 */
fun highlightSearchMatches(
    source: AnnotatedString,
    query: String,
    colors: BangentColors,
    activeOccurrence: Int? = null,
    activeRange: TextMatchRange? = null,
): AnnotatedString {
    if (query.isBlank() || source.text.isEmpty()) return source
    val ranges = findMatchRanges(source.text, query)
    if (ranges.isEmpty()) return source
    val matchStyle = SpanStyle(
        background = colors.iris.copy(alpha = if (colors.dark) 0.28f else 0.18f),
        color = colors.ink,
    )
    val activeStyle = SpanStyle(
        background = colors.iris,
        color = colors.onIris,
        fontWeight = FontWeight.Medium,
    )
    return buildAnnotatedString {
        append(source)
        ranges.forEachIndexed { index, range ->
            val isActive = (activeRange != null && range == activeRange) ||
                (activeRange == null && activeOccurrence != null && index == activeOccurrence)
            addStyle(
                style = if (isActive) activeStyle else matchStyle,
                start = range.start,
                end = range.endExclusive,
            )
        }
    }
}

fun highlightSearchMatches(
    text: String,
    query: String,
    colors: BangentColors,
    activeOccurrence: Int? = null,
    activeRange: TextMatchRange? = null,
): AnnotatedString = highlightSearchMatches(
    source = AnnotatedString(text),
    query = query,
    colors = colors,
    activeOccurrence = activeOccurrence,
    activeRange = activeRange,
)

/**
 * Markdown renderer tuned for streaming replies: unclosed code fences stay in their code container,
 * GFM tables scroll horizontally inside their bounds, diff fences carry semantic token colours,
 * and inline styles nest cleanly while preserving project file links.
 */
@Composable
fun MarkdownText(
    text: String,
    modifier: Modifier = Modifier,
    color: Color = Bangent.colors.ink,
    searchQuery: String = "",
    activeProseOccurrence: Int? = null,
    activeCodeBlockIndex: Int? = null,
    activeCodeOccurrence: Int? = null,
) {
    val colors = Bangent.colors
    val codeWash = colors.surface2
    val iris = colors.iris
    val links = LocalFileLinks.current
    val uriHandler = LocalUriHandler.current
    val parsedBlocks = remember(text) { parseMarkdown(text) }
    val rendered = remember(parsedBlocks, codeWash, iris, links, uriHandler) {
        val fileLinkStyle = TextLinkStyles(SpanStyle(color = iris))
        val externalLinkStyle = TextLinkStyles(SpanStyle(color = iris, textDecoration = TextDecoration.Underline))
        val unknown = mutableListOf<String>()
        val resolveFileLink: ((String) -> LinkAnnotation?)? = links?.let { files ->
            { code ->
                val path = files.pathOf(code)
                when (path?.let(files::exists)) {
                    true -> LinkAnnotation.Clickable(path, fileLinkStyle) { files.open(path) }
                    null -> {
                        if (path != null) unknown += path
                        null
                    }
                    false -> null
                }
            }
        }

        val renderedBlocks = parsedBlocks.mapNotNull { block ->
            when (block) {
                is MarkdownBlock.Code -> RenderedBlock.Code(block.language, block.code)
                is MarkdownBlock.Prose -> {
                    val annotated = buildProseString(
                        lines = block.lines,
                        codeWash = codeWash,
                        externalLinkStyle = externalLinkStyle,
                        uriHandler = uriHandler,
                        fileLink = resolveFileLink,
                    )
                    if (annotated.text.isEmpty()) null else RenderedBlock.Prose(annotated)
                }
                is MarkdownBlock.Table -> RenderedBlock.Table(
                    headers = block.headers.map {
                        buildInlineString(it, codeWash, externalLinkStyle, uriHandler, resolveFileLink)
                    },
                    alignments = block.alignments,
                    rows = block.rows.map { row ->
                        row.map { cell ->
                            buildInlineString(cell, codeWash, externalLinkStyle, uriHandler, resolveFileLink)
                        }
                    },
                )
            }
        }
        RenderedMarkdown(renderedBlocks, unknown.distinct())
    }

    val displayBlocks = remember(rendered.blocks, searchQuery, activeProseOccurrence, colors) {
        if (searchQuery.isBlank()) {
            rendered.blocks
        } else {
            var proseCursor = 0
            fun highlightSegment(segment: AnnotatedString): AnnotatedString {
                val count = findMatchRanges(segment.text, searchQuery).size
                val localActive = activeProseOccurrence?.let { target ->
                    (target - proseCursor).takeIf { it in 0 until count }
                }
                proseCursor += count
                return if (count == 0) segment else highlightSearchMatches(segment, searchQuery, colors, activeOccurrence = localActive)
            }
            rendered.blocks.map { block ->
                when (block) {
                    is RenderedBlock.Code -> block
                    is RenderedBlock.Prose -> RenderedBlock.Prose(highlightSegment(block.text))
                    is RenderedBlock.Table -> RenderedBlock.Table(
                        headers = block.headers.map(::highlightSegment),
                        alignments = block.alignments,
                        rows = block.rows.map { row -> row.map(::highlightSegment) },
                    )
                }
            }
        }
    }

    Column(modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        var codeBlockIndex = 0
        displayBlocks.forEach { block ->
            when (block) {
                is RenderedBlock.Code -> {
                    val idx = codeBlockIndex++
                    CodeBlock(
                        code = block.code,
                        language = block.language,
                        searchQuery = searchQuery,
                        activeOccurrence = if (activeCodeBlockIndex == idx) activeCodeOccurrence else null,
                    )
                }
                is RenderedBlock.Prose -> Text(
                    text = block.text,
                    style = TextStyles.body,
                    color = color,
                )
                is RenderedBlock.Table -> MarkdownTable(block, color)
            }
        }
    }

    if (links != null && rendered.unknownPaths.isNotEmpty()) {
        val asked = rendered.unknownPaths
        LaunchedEffect(asked, links) { asked.forEach(links.ask) }
    }
}

private fun buildProseString(
    lines: List<MarkdownLine>,
    codeWash: Color,
    externalLinkStyle: TextLinkStyles,
    uriHandler: UriHandler,
    fileLink: ((String) -> LinkAnnotation?)?,
): AnnotatedString = buildAnnotatedString {
    lines.forEachIndexed { index, line ->
        if (index > 0) append('\n')
        when (line) {
            is MarkdownLine.Heading -> withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) {
                appendInlines(line.inlines, codeWash, externalLinkStyle, uriHandler, fileLink, inExternalLink = false)
            }
            is MarkdownLine.Paragraph -> {
                appendInlines(line.inlines, codeWash, externalLinkStyle, uriHandler, fileLink, inExternalLink = false)
            }
        }
    }
}

private fun buildInlineString(
    inlines: List<MarkdownInline>,
    codeWash: Color,
    externalLinkStyle: TextLinkStyles,
    uriHandler: UriHandler,
    fileLink: ((String) -> LinkAnnotation?)?,
): AnnotatedString = buildAnnotatedString {
    appendInlines(inlines, codeWash, externalLinkStyle, uriHandler, fileLink, inExternalLink = false)
}

private fun AnnotatedString.Builder.appendInlines(
    inlines: List<MarkdownInline>,
    codeWash: Color,
    externalLinkStyle: TextLinkStyles,
    uriHandler: UriHandler,
    fileLink: ((String) -> LinkAnnotation?)?,
    inExternalLink: Boolean,
) {
    for (node in inlines) {
        when (node) {
            is MarkdownInline.Text -> append(node.value)
            is MarkdownInline.Code -> {
                val annotation = if (inExternalLink) null else fileLink?.invoke(node.value)
                withStyle(SpanStyle(fontFamily = GeistMono, fontSize = TextStyles.mono.fontSize, background = codeWash)) {
                    if (annotation != null) {
                        withLink(annotation) { append(node.value) }
                    } else {
                        append(node.value)
                    }
                }
            }
            is MarkdownInline.Bold -> withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) {
                appendInlines(node.children, codeWash, externalLinkStyle, uriHandler, fileLink, inExternalLink)
            }
            is MarkdownInline.Italic -> withStyle(SpanStyle(fontStyle = FontStyle.Italic)) {
                appendInlines(node.children, codeWash, externalLinkStyle, uriHandler, fileLink, inExternalLink)
            }
            is MarkdownInline.Strike -> withStyle(SpanStyle(textDecoration = TextDecoration.LineThrough)) {
                appendInlines(node.children, codeWash, externalLinkStyle, uriHandler, fileLink, inExternalLink)
            }
            is MarkdownInline.Link -> {
                val url = node.url.trim()
                if (!inExternalLink && isSafeExternalUrl(url)) {
                    val annotation = LinkAnnotation.Url(url, externalLinkStyle) {
                        runCatching { uriHandler.openUri(url) }
                    }
                    withLink(annotation) {
                        appendInlines(node.label, codeWash, externalLinkStyle, uriHandler, fileLink, inExternalLink = true)
                    }
                } else {
                    appendInlines(node.label, codeWash, externalLinkStyle, uriHandler, fileLink, inExternalLink)
                }
            }
        }
    }
}

@Composable
private fun CodeBlock(
    code: String,
    language: String,
    searchQuery: String = "",
    activeOccurrence: Int? = null,
) {
    val colors = Bangent.colors
    val displayCode = remember(code) { code.trimEnd('\n') }
    val isDiff = remember(language) { isDiffLanguage(language) }
    val styledDiff = remember(displayCode, isDiff, colors.ink, colors.ink2, colors.ok, colors.bad) {
        if (!isDiff) {
            null
        } else {
            val parsed = parseDiff(displayCode, maxLines = null)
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
    val highlightedContent = remember(styledDiff, displayCode, searchQuery, activeOccurrence, colors) {
        when {
            styledDiff != null -> highlightSearchMatches(styledDiff, searchQuery, colors, activeOccurrence = activeOccurrence)
            searchQuery.isNotBlank() -> highlightSearchMatches(displayCode, searchQuery, colors, activeOccurrence = activeOccurrence)
            else -> null
        }
    }

    Column(
        Modifier
            .fillMaxWidth()
            .clip(Radius.md)
            .background(colors.surface2)
            .border(1.dp, colors.hairline, Radius.md),
    ) {
        DisableSelection {
            Row(
                Modifier
                    .fillMaxWidth()
                    .padding(start = 12.dp, end = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (language.isNotBlank()) {
                    Text(
                        text = language,
                        style = TextStyles.mono,
                        color = colors.ink2,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                } else {
                    Spacer(Modifier.weight(1f))
                }
                CopyActionButton(
                    textToCopy = displayCode,
                    copyDescription = stringResource(R.string.reading_copy_code),
                    copiedDescription = stringResource(R.string.reading_copied),
                    showCopiedLabel = true,
                )
            }
            HorizontalDivider(thickness = 1.dp, color = colors.hairline)
        }

        val codeModifier = Modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState())
            .padding(horizontal = 12.dp, vertical = 10.dp)
        if (highlightedContent != null) {
            Text(
                text = highlightedContent,
                style = TextStyles.mono,
                color = colors.ink,
                softWrap = false,
                modifier = codeModifier,
            )
        } else {
            Text(
                text = displayCode,
                style = TextStyles.mono,
                color = colors.ink,
                softWrap = false,
                modifier = codeModifier,
            )
        }
    }
}

private class TableRowMetrics {
    var rowHeights: IntArray = IntArray(0)
}

@Composable
private fun MarkdownTable(table: RenderedBlock.Table, textColor: Color) {
    val colors = Bangent.colors
    val columns = table.headers.size
    if (columns == 0) return
    val rowCount = 1 + table.rows.size
    val density = LocalDensity.current
    val screenWidth = LocalConfiguration.current.screenWidthDp.dp
    val minTableWidthPx = with(density) { (screenWidth - 32.dp).coerceAtLeast(220.dp).roundToPx() }
    val minColPx = with(density) { 72.dp.roundToPx() }
    val maxColPx = with(density) { 220.dp.roundToPx() }
    val metrics = remember { TableRowMetrics() }

    Box(
        Modifier
            .fillMaxWidth()
            .clip(Radius.md)
            .background(colors.surface)
            .border(1.dp, colors.hairline, Radius.md)
            .horizontalScroll(rememberScrollState()),
    ) {
        Layout(
            modifier = Modifier.drawBehind {
                val heights = metrics.rowHeights
                if (heights.isEmpty()) return@drawBehind
                drawRect(
                    color = colors.surface2,
                    topLeft = Offset.Zero,
                    size = Size(size.width, heights[0].toFloat()),
                )
                val stroke = 1.dp.toPx()
                var y = 0f
                for (r in 0 until heights.size - 1) {
                    y += heights[r].toFloat()
                    drawLine(
                        color = colors.hairline,
                        start = Offset(0f, y - stroke / 2f),
                        end = Offset(size.width, y - stroke / 2f),
                        strokeWidth = stroke,
                    )
                }
            },
            content = {
                table.headers.forEachIndexed { col, header ->
                    val align = table.alignments.getOrNull(col).toTextAlign()
                    Box(Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
                        Text(
                            text = header,
                            style = TextStyles.caption.copy(fontWeight = FontWeight.SemiBold),
                            color = colors.ink,
                            textAlign = align,
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                }
                table.rows.forEach { row ->
                    for (col in 0 until columns) {
                        val cell = row.getOrNull(col) ?: AnnotatedString("")
                        val align = table.alignments.getOrNull(col).toTextAlign()
                        Box(Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
                            Text(
                                text = cell,
                                style = TextStyles.caption,
                                color = textColor,
                                textAlign = align,
                                modifier = Modifier.fillMaxWidth(),
                            )
                        }
                    }
                }
            },
        ) { measurables, _ ->
            val colWidths = IntArray(columns)
            for (c in 0 until columns) {
                var width = minColPx
                for (r in 0 until rowCount) {
                    val idx = r * columns + c
                    if (idx < measurables.size) {
                        width = maxOf(width, measurables[idx].maxIntrinsicWidth(Constraints.Infinity))
                    }
                }
                colWidths[c] = width.coerceIn(minColPx, maxColPx)
            }

            val naturalTotal = colWidths.sum()
            if (naturalTotal < minTableWidthPx) {
                val extra = minTableWidthPx - naturalTotal
                val perCol = extra / columns
                val remainder = extra % columns
                for (c in 0 until columns) {
                    colWidths[c] += perCol + if (c == columns - 1) remainder else 0
                }
            }

            val placeables = Array(measurables.size) { idx ->
                val c = idx % columns
                val colW = colWidths[c]
                measurables[idx].measure(
                    Constraints(minWidth = colW, maxWidth = colW, minHeight = 0, maxHeight = Constraints.Infinity),
                )
            }

            val rowHeights = IntArray(rowCount)
            for (r in 0 until rowCount) {
                var h = 0
                for (c in 0 until columns) {
                    val idx = r * columns + c
                    if (idx < placeables.size) {
                        h = maxOf(h, placeables[idx].height)
                    }
                }
                rowHeights[r] = h
            }
            metrics.rowHeights = rowHeights

            val totalWidth = colWidths.sum()
            val totalHeight = rowHeights.sum()
            layout(totalWidth, totalHeight) {
                var y = 0
                for (r in 0 until rowCount) {
                    var x = 0
                    for (c in 0 until columns) {
                        val idx = r * columns + c
                        if (idx < placeables.size) {
                            placeables[idx].placeRelative(x, y)
                        }
                        x += colWidths[c]
                    }
                    y += rowHeights[r]
                }
            }
        }
    }
}

private fun TableAlign?.toTextAlign(): TextAlign = when (this) {
    TableAlign.Center -> TextAlign.Center
    TableAlign.Right -> TextAlign.End
    TableAlign.Left, TableAlign.None, null -> TextAlign.Start
}

private const val COPIED_FEEDBACK_MS = 1800L

/**
 * Restrained >=44dp copy control shared by code blocks and messages: writes to clipboard,
 * fires a light haptic tick, and springs into a brief confirmed state before settling back.
 */
@Composable
fun CopyActionButton(
    textToCopy: String,
    copyDescription: String,
    copiedDescription: String,
    modifier: Modifier = Modifier,
    showCopiedLabel: Boolean = false,
) {
    val colors = Bangent.colors
    val clipboard = LocalClipboardManager.current
    val haptic = LocalHapticFeedback.current
    var copyTick by remember(textToCopy) { mutableIntStateOf(0) }
    var copied by remember(textToCopy) { mutableStateOf(false) }

    LaunchedEffect(copyTick) {
        if (copyTick > 0) {
            copied = true
            delay(COPIED_FEEDBACK_MS)
            copied = false
        }
    }

    val source = remember { MutableInteractionSource() }
    Box(
        modifier = modifier
            .heightIn(min = 44.dp)
            .widthIn(min = 44.dp)
            .clickable(
                interactionSource = source,
                indication = null,
                role = Role.Button,
                onClick = {
                    clipboard.setText(AnnotatedString(textToCopy))
                    haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                    copied = true
                    copyTick++
                },
            )
            .pressScale(source)
            .clip(Radius.sm)
            .indication(source, ripple(color = colors.ink))
            .semantics { contentDescription = if (copied) copiedDescription else copyDescription }
            .padding(horizontal = if (copied && showCopiedLabel) 10.dp else 8.dp),
        contentAlignment = Alignment.Center,
    ) {
        AnimatedContent(
            targetState = copied,
            transitionSpec = {
                (scaleIn(Motion.press(), initialScale = 0.8f) + fadeIn(Motion.fast())) togetherWith
                    (scaleOut(Motion.fast(), targetScale = 0.8f) + fadeOut(Motion.fast()))
            },
            label = "copy",
        ) { isCopied ->
            if (isCopied) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Icon(
                        imageVector = Icons.Outlined.Check,
                        contentDescription = null,
                        tint = colors.ok,
                        modifier = Modifier.size(16.dp),
                    )
                    if (showCopiedLabel) {
                        Text(
                            text = copiedDescription,
                            style = TextStyles.caption,
                            color = colors.ok,
                            maxLines = 1,
                        )
                    }
                }
            } else {
                Icon(
                    imageVector = Icons.Outlined.ContentCopy,
                    contentDescription = null,
                    tint = colors.ink2,
                    modifier = Modifier.size(16.dp),
                )
            }
        }
    }
}
