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

/** Markdown light enough for a reply: fenced code, headings, inline code and bold. */
@Composable
fun MarkdownText(
    text: String,
    modifier: Modifier = Modifier,
    color: Color = Bangent.colors.ink,
) {
    val codeWash = Bangent.colors.surface2
    Column(modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        for (segment in segments(text)) {
            if (segment.code != null) {
                CodeBlock(segment.code, segment.language)
            } else if (segment.body.isNotBlank()) {
                Text(
                    text = inline(segment.body.trim('\n'), codeWash),
                    style = TextStyles.body,
                    color = color,
                )
            }
        }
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

private fun inline(source: String, codeWash: Color): AnnotatedString = buildAnnotatedString {
    source.lines().forEachIndexed { number, line ->
        if (number > 0) append('\n')
        val heading = Heading.find(line)
        if (heading != null) {
            withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) { spans(line.substring(heading.range.last + 1), codeWash) }
        } else {
            spans(line, codeWash)
        }
    }
}

private fun AnnotatedString.Builder.spans(source: String, codeWash: Color) {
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
                withStyle(SpanStyle(fontFamily = GeistMono, fontSize = TextStyles.mono.fontSize, background = codeWash)) {
                    append(source.substring(index + 1, end))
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
