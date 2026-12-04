package dev.bangent.app.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.withLink
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import dev.bangent.app.ui.theme.Bangent
import dev.bangent.app.ui.theme.GeistMono
import dev.bangent.app.ui.theme.Radius
import dev.bangent.app.ui.theme.TextStyles

private data class Segment(val code: String?, val language: String, val body: String)

private fun segments(text: String): List<Segment> {
    val result = mutableListOf<Segment>()
    var cursor = 0
    while (cursor < text.length) {
        val start = text.indexOf("```", cursor)
        if (start < 0) {
            result += Segment(null, "", text.substring(cursor))
            break
        }
        if (start > cursor) result += Segment(null, "", text.substring(cursor, start))
        val lineEnd = text.indexOf('\n', start + 3)
        val fenceEnd = if (lineEnd < 0) -1 else text.indexOf("```", lineEnd)
        if (lineEnd < 0 || fenceEnd < 0) {
            result += Segment(null, "", text.substring(start))
            break
        }
        val language = text.substring(start + 3, lineEnd).trim()
        result += Segment(text.substring(lineEnd + 1, fenceEnd), language, "")
        cursor = fenceEnd + 3
        if (cursor < text.length && text[cursor] == '\n') cursor++
    }
    return result
}

private data class RenderedMarkdown(
    val segments: List<Segment>,
    val inlineBlocks: List<AnnotatedString?>,
    val unknownPaths: List<String>,
)

/** Markdown light enough for a reply: fenced code, headings, inline code and bold. */
@Composable
fun MarkdownText(
    text: String,
    modifier: Modifier = Modifier,
    color: Color = Bangent.colors.ink,
) {
    val codeWash = Bangent.colors.surface2
    val iris = Bangent.colors.iris
    val links = LocalFileLinks.current
    val parsedSegments = remember(text) { segments(text) }
    val rendered = remember(parsedSegments, codeWash, iris, links) {
        val linkStyle = TextLinkStyles(SpanStyle(color = iris))
        val unknown = mutableListOf<String>()
        val inlineBlocks = parsedSegments.map { segment ->
            if (segment.code != null || segment.body.isBlank()) {
                null
            } else {
                val link: ((String) -> LinkAnnotation?)? = links?.let { files ->
                    { code ->
                        val path = files.pathOf(code)
                        when (path?.let(files::exists)) {
                            true -> LinkAnnotation.Clickable(path, linkStyle) { files.open(path) }
                            null -> { if (path != null) unknown += path; null }
                            false -> null
                        }
                    }
                }
                inline(segment.body.trim('\n'), codeWash, link)
            }
        }
        RenderedMarkdown(parsedSegments, inlineBlocks, unknown.distinct())
    }
    Column(modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        rendered.segments.forEachIndexed { index, segment ->
            if (segment.code != null) {
                CodeBlock(segment.code, segment.language)
            } else {
                val styled = rendered.inlineBlocks[index]
                if (styled != null) {
                    Text(
                        text = styled,
                        style = TextStyles.body,
                        color = color,
                    )
                }
            }
        }
    }
    if (links != null && rendered.unknownPaths.isNotEmpty()) {
        val asked = rendered.unknownPaths
        LaunchedEffect(asked, links) { asked.forEach(links.ask) }
    }
}

@Composable
private fun CodeBlock(code: String, language: String) {
    val colors = Bangent.colors
    Column(
        Modifier
            .fillMaxWidth()
            .background(colors.surface2, Radius.md)
            .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        if (language.isNotBlank()) Text(language, style = TextStyles.caption, color = colors.ink2)
        Text(
            text = code.trimEnd(),
            style = TextStyles.mono,
            color = colors.ink,
            softWrap = false,
            modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
        )
    }
}

private val Heading = Regex("^#{1,6}\\s+")

private fun inline(source: String, codeWash: Color, link: ((String) -> LinkAnnotation?)?): AnnotatedString = buildAnnotatedString {
    source.lines().forEachIndexed { number, line ->
        if (number > 0) append('\n')
        val heading = Heading.find(line)
        if (heading != null) {
            withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) { spans(line.substring(heading.range.last + 1), codeWash, link) }
        } else {
            spans(line, codeWash, link)
        }
    }
}

private fun AnnotatedString.Builder.spans(source: String, codeWash: Color, link: ((String) -> LinkAnnotation?)?) {
    var index = 0
    while (index < source.length) {
        when {
            source.startsWith("**", index) -> {
                val end = source.indexOf("**", index + 2)
                if (end < 0) {
                    append(source.substring(index)); return
                }
                withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) { append(source.substring(index + 2, end)) }
                index = end + 2
            }

            source[index] == '`' -> {
                val end = source.indexOf('`', index + 1)
                if (end < 0) {
                    append(source.substring(index)); return
                }
                val code = source.substring(index + 1, end)
                val annotation = link?.invoke(code)
                withStyle(SpanStyle(fontFamily = GeistMono, fontSize = TextStyles.mono.fontSize, background = codeWash)) {
                    if (annotation != null) withLink(annotation) { append(code) } else append(code)
                }
                index = end + 1
            }

            else -> {
                append(source[index])
                index++
            }
        }
    }
}
