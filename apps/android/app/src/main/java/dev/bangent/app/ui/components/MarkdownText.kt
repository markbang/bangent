package dev.bangent.app.ui.components

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

private data class Segment(val code: String?, val language: String, val body: String)

private val CodeBackground = Color(0xFF14151B)
private val CodeForeground = Color(0xFFE7E5EE)
private val CodeMuted = Color(0xFF9D9DAB)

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

/** Markdown light enough for a chat bubble: fenced code, inline code and bold. */
@Composable
fun MarkdownText(
    text: String,
    modifier: Modifier = Modifier,
    color: Color = MaterialTheme.colorScheme.onSurface,
) {
    Column(modifier) {
        for (segment in segments(text)) {
            if (segment.code != null) {
                CodeBlock(segment.code, segment.language)
            } else if (segment.body.isNotEmpty()) {
                Text(
                    text = inline(segment.body),
                    style = MaterialTheme.typography.bodyLarge,
                    color = color,
                )
            }
        }
    }
}

@Composable
private fun CodeBlock(code: String, language: String) {
    Surface(
        shape = MaterialTheme.shapes.medium,
        color = CodeBackground,
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 6.dp),
    ) {
        Column(Modifier.padding(14.dp)) {
            if (language.isNotBlank()) {
                Text(
                    text = language,
                    style = MaterialTheme.typography.labelSmall,
                    color = CodeMuted,
                )
            }
            Text(
                text = code.trimEnd(),
                style = MaterialTheme.typography.bodyMedium.copy(fontFamily = FontFamily.Monospace, lineHeight = 20.sp),
                color = CodeForeground,
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
            )
        }
    }
}

private fun inline(source: String): AnnotatedString = buildAnnotatedString {
    var index = 0
    while (index < source.length) {
        when {
            source.startsWith("**", index) -> {
                val end = source.indexOf("**", index + 2)
                if (end < 0) {
                    append(source.substring(index)); break
                }
                pushStyle(SpanStyle(fontWeight = FontWeight.SemiBold))
                append(source.substring(index + 2, end))
                pop()
                index = end + 2
            }

            source[index] == '`' -> {
                val end = source.indexOf('`', index + 1)
                if (end < 0) {
                    append(source.substring(index)); break
                }
                pushStyle(
                    SpanStyle(
                        fontFamily = FontFamily.Monospace,
                        background = Color(0x1A000000),
                        fontSize = 14.sp,
                    ),
                )
                append(source.substring(index + 1, end))
                pop()
                index = end + 1
            }

            else -> {
                append(source[index])
                index++
            }
        }
    }
}

/** Selection support for long assistant answers. */
@Composable
fun SelectableMarkdown(text: String, modifier: Modifier = Modifier) {
    SelectionContainer(modifier) { MarkdownText(text) }
}
