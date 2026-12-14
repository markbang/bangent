package dev.bangent.app.ui.components

import dev.bangent.app.data.TextMatchRange

enum class TableAlign { None, Left, Center, Right }

sealed interface MarkdownInline {
    data class Text(val value: String) : MarkdownInline
    data class Code(val value: String) : MarkdownInline
    data class Bold(val children: List<MarkdownInline>) : MarkdownInline
    data class Italic(val children: List<MarkdownInline>) : MarkdownInline
    data class Strike(val children: List<MarkdownInline>) : MarkdownInline
    data class Link(val label: List<MarkdownInline>, val url: String) : MarkdownInline
}

sealed interface MarkdownLine {
    val inlines: List<MarkdownInline>

    data class Paragraph(override val inlines: List<MarkdownInline>) : MarkdownLine
    data class Heading(val level: Int, override val inlines: List<MarkdownInline>) : MarkdownLine
}

sealed interface MarkdownBlock {
    data class Prose(val lines: List<MarkdownLine>) : MarkdownBlock
    data class Code(val language: String, val code: String, val closed: Boolean) : MarkdownBlock
    data class Table(
        val headers: List<List<MarkdownInline>>,
        val alignments: List<TableAlign>,
        val rows: List<List<List<MarkdownInline>>>,
    ) : MarkdownBlock
}

fun isDiffLanguage(language: String): Boolean {
    val normalized = language.trim().lowercase()
    return normalized == "diff" || normalized == "patch"
}

private val ChatPath = Regex("/s/([0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12})")

internal fun linkedChatId(url: String): String? = ChatPath.matchEntire(url)?.groupValues?.get(1)

fun isSafeExternalUrl(url: String): Boolean {
    val trimmed = url.trim()
    if (trimmed.isEmpty() || trimmed.any { it.isWhitespace() }) return false
    val lower = trimmed.lowercase()
    return when {
        lower.startsWith("https://") -> trimmed.length > "https://".length
        lower.startsWith("http://") -> trimmed.length > "http://".length
        lower.startsWith("mailto:") -> trimmed.length > "mailto:".length
        else -> false
    }
}

private val HeadingPattern = Regex("^(#{1,6})\\s+(.*)$")
private val TableDelimiterCell = Regex("^:?-{1,}:?$")

private data class FenceOpen(val char: Char, val length: Int, val language: String)

private fun parseFenceOpen(line: String): FenceOpen? {
    var i = 0
    while (i < line.length && i < 3 && line[i] == ' ') i++
    if (i >= line.length) return null
    val ch = line[i]
    if (ch != '`' && ch != '~') return null
    var len = 0
    while (i + len < line.length && line[i + len] == ch) len++
    if (len < 3) return null
    val rest = line.substring(i + len)
    if (ch == '`' && rest.contains('`')) return null
    val language = rest.trim().takeWhile { !it.isWhitespace() }
    return FenceOpen(ch, len, language)
}

private fun isFenceClose(line: String, open: FenceOpen): Boolean {
    var i = 0
    while (i < line.length && i < 3 && line[i] == ' ') i++
    var len = 0
    while (i + len < line.length && line[i + len] == open.char) len++
    if (len < open.length) return false
    for (j in i + len until line.length) {
        if (line[j] != ' ' && line[j] != '\t') return false
    }
    return true
}

/**
 * Splits a markdown reply into prose, fenced code blocks (including streaming unclosed fences),
 * and GFM tables so streaming tokens land directly in their final containers without layout jumps.
 */
fun parseMarkdown(source: String): List<MarkdownBlock> {
    if (source.isEmpty()) return emptyList()
    val lines = source.replace("\r\n", "\n").replace('\r', '\n').split('\n')
    val blocks = mutableListOf<MarkdownBlock>()
    val proseLines = mutableListOf<String>()

    fun flushProse() {
        val first = proseLines.indexOfFirst { it.isNotBlank() }
        if (first < 0) {
            proseLines.clear()
            return
        }
        val last = proseLines.indexOfLast { it.isNotBlank() }
        val parsedLines = proseLines.subList(first, last + 1).map { line ->
            val heading = HeadingPattern.matchEntire(line)
            if (heading != null) {
                MarkdownLine.Heading(
                    level = heading.groupValues[1].length,
                    inlines = parseInlineMarkdown(heading.groupValues[2]),
                )
            } else {
                MarkdownLine.Paragraph(parseInlineMarkdown(line))
            }
        }
        blocks += MarkdownBlock.Prose(parsedLines)
        proseLines.clear()
    }

    var i = 0
    while (i < lines.size) {
        val line = lines[i]
        val fence = parseFenceOpen(line)
        if (fence != null) {
            flushProse()
            val codeLines = mutableListOf<String>()
            var closed = false
            i++
            while (i < lines.size) {
                if (isFenceClose(lines[i], fence)) {
                    closed = true
                    i++
                    break
                }
                codeLines += lines[i]
                i++
            }
            blocks += MarkdownBlock.Code(
                language = fence.language,
                code = codeLines.joinToString("\n"),
                closed = closed,
            )
            continue
        }

        val table = if (i + 1 < lines.size) tryParseTable(lines, i) else null
        if (table != null) {
            flushProse()
            blocks += table.first
            i = table.second
            continue
        }

        proseLines += line
        i++
    }
    flushProse()
    return blocks
}

internal data class MarkdownCodePosition(val index: Int, val range: TextMatchRange, val diff: Boolean)

internal fun normalizedLineRange(source: String, range: TextMatchRange): TextMatchRange? {
    fun normalizedOffset(boundary: Int): Int? {
        if (boundary in 1 until source.length && source[boundary - 1] == '\r' && source[boundary] == '\n') return null
        var size = boundary
        for (i in 1 until boundary) if (source[i - 1] == '\r' && source[i] == '\n') size--
        return size
    }

    return TextMatchRange(normalizedOffset(range.start) ?: return null, normalizedOffset(range.endExclusive) ?: return null)
}

internal fun findMarkdownCodePosition(source: String, range: TextMatchRange): MarkdownCodePosition? {
    val (start, end) = normalizedLineRange(source, range) ?: return null
    val normalized = source.replace("\r\n", "\n").replace('\r', '\n')
    var fence: FenceOpen? = null
    var codeIndex = 0
    var lineAt = 0
    var contentAt = 0

    fun inside(open: FenceOpen, until: Int): MarkdownCodePosition? =
        if (start >= contentAt && end <= until) {
            MarkdownCodePosition(codeIndex, TextMatchRange(start - contentAt, end - contentAt), isDiffLanguage(open.language))
        } else null

    for (line in normalized.lineSequence()) {
        val open = fence
        if (open == null) {
            fence = parseFenceOpen(line)
            if (fence != null) contentAt = lineAt + line.length + 1
        } else if (isFenceClose(line, open)) {
            inside(open, lineAt - 1)?.let { return it }
            codeIndex++
            fence = null
        }
        lineAt += line.length + 1
    }
    return fence?.let { inside(it, normalized.length) }
}

private fun tryParseTable(lines: List<String>, start: Int): Pair<MarkdownBlock.Table, Int>? {
    val headerLine = lines[start]
    val delimiterLine = lines[start + 1]
    if (!headerLine.contains('|') || !delimiterLine.contains('|')) return null

    val headerCells = splitTableCells(headerLine)
    val delimiterCells = splitTableCells(delimiterLine)
    if (headerCells.isEmpty() || headerCells.size != delimiterCells.size) return null

    val alignments = mutableListOf<TableAlign>()
    for (cell in delimiterCells) {
        val trimmed = cell.trim()
        if (!TableDelimiterCell.matches(trimmed)) return null
        val left = trimmed.startsWith(':')
        val right = trimmed.endsWith(':')
        alignments += when {
            left && right -> TableAlign.Center
            left -> TableAlign.Left
            right -> TableAlign.Right
            else -> TableAlign.None
        }
    }

    val colCount = headerCells.size
    val bodyRows = mutableListOf<List<List<MarkdownInline>>>()
    var i = start + 2
    while (i < lines.size) {
        val rowLine = lines[i]
        if (rowLine.isBlank() || !rowLine.contains('|') || parseFenceOpen(rowLine) != null || HeadingPattern.matches(rowLine)) {
            break
        }
        val rawCells = splitTableCells(rowLine)
        val normalized = List(colCount) { col ->
            val raw = rawCells.getOrNull(col).orEmpty()
            parseInlineMarkdown(raw)
        }
        bodyRows += normalized
        i++
    }

    val parsedHeaders = headerCells.map { parseInlineMarkdown(it) }
    return MarkdownBlock.Table(parsedHeaders, alignments, bodyRows) to i
}

internal fun splitTableCells(line: String): List<String> {
    var trimmed = line.trim()
    if (trimmed.startsWith('|')) trimmed = trimmed.substring(1)
    if (trimmed.endsWith('|') && !isEscapedAt(trimmed, trimmed.length - 1)) {
        trimmed = trimmed.substring(0, trimmed.length - 1)
    }
    if (trimmed.isEmpty()) return emptyList()

    val cells = mutableListOf<String>()
    val current = StringBuilder()
    var i = 0
    var inCodeTicks = 0
    while (i < trimmed.length) {
        val ch = trimmed[i]
        if (ch == '\\' && i + 1 < trimmed.length && trimmed[i + 1] == '|' && inCodeTicks == 0) {
            current.append('|')
            i += 2
            continue
        }
        if (ch == '`') {
            var count = 0
            while (i + count < trimmed.length && trimmed[i + count] == '`') count++
            if (inCodeTicks == 0) {
                inCodeTicks = count
            } else if (inCodeTicks == count) {
                inCodeTicks = 0
            }
            repeat(count) { current.append('`') }
            i += count
            continue
        }
        if (ch == '|' && inCodeTicks == 0) {
            cells += current.toString().trim()
            current.clear()
            i++
            continue
        }
        current.append(ch)
        i++
    }
    cells += current.toString().trim()
    return cells
}

private fun isEscapedAt(text: String, index: Int): Boolean {
    var backslashes = 0
    var cursor = index - 1
    while (cursor >= 0 && text[cursor] == '\\') {
        backslashes++
        cursor--
    }
    return backslashes % 2 == 1
}

private const val ESCAPABLE = "\\`*_[]()~|"

fun parseInlineMarkdown(source: String): List<MarkdownInline> {
    if (source.isEmpty()) return emptyList()
    val raw = parseInlineRange(source, 0, source.length)
    return coalesceText(raw)
}

private fun parseInlineRange(source: String, start: Int, end: Int): List<MarkdownInline> {
    val result = mutableListOf<MarkdownInline>()
    val text = StringBuilder()

    fun flushText() {
        if (text.isNotEmpty()) {
            result += MarkdownInline.Text(text.toString())
            text.clear()
        }
    }

    var i = start
    while (i < end) {
        val ch = source[i]

        // Backslash escape for markdown punctuation.
        if (ch == '\\' && i + 1 < end && source[i + 1] in ESCAPABLE) {
            text.append(source[i + 1])
            i += 2
            continue
        }

        // Inline code span (`code` or ``code with `tick` ``).
        if (ch == '`') {
            var tickCount = 0
            while (i + tickCount < end && source[i + tickCount] == '`') tickCount++
            val closeIndex = findClosingBackticks(source, i + tickCount, end, tickCount)
            if (closeIndex >= 0) {
                flushText()
                var code = source.substring(i + tickCount, closeIndex)
                if (code.length >= 2 && code.startsWith(' ') && code.endsWith(' ') && code.any { it != ' ' }) {
                    code = code.substring(1, code.length - 1)
                }
                result += MarkdownInline.Code(code)
                i = closeIndex + tickCount
                continue
            }
            repeat(tickCount) { text.append('`') }
            i += tickCount
            continue
        }

        // Markdown link [label](url).
        if (ch == '[') {
            val link = tryParseLink(source, i, end)
            if (link != null) {
                flushText()
                result += link.first
                i = link.second
                continue
            }
        }

        // Strikethrough ~~text~~.
        if (ch == '~' && i + 2 < end && source[i + 1] == '~' && !source[i + 2].isWhitespace()) {
            val close = findClosingDelimiter(source, i + 2, end, "~~")
            if (close > i + 2) {
                flushText()
                result += MarkdownInline.Strike(parseInlineRange(source, i + 2, close))
                i = close + 2
                continue
            }
        }

        // Bold + Italic ***text***.
        if (ch == '*' && i + 3 < end && source[i + 1] == '*' && source[i + 2] == '*' && !source[i + 3].isWhitespace()) {
            val close = findClosingDelimiter(source, i + 3, end, "***")
            if (close > i + 3) {
                flushText()
                result += MarkdownInline.Bold(listOf(MarkdownInline.Italic(parseInlineRange(source, i + 3, close))))
                i = close + 3
                continue
            }
        }

        // Bold **text** or intraword-safe __text__.
        if ((ch == '*' || ch == '_') && i + 2 < end && source[i + 1] == ch && !source[i + 2].isWhitespace()) {
            val delim = if (ch == '*') "**" else "__"
            val validStart = ch == '*' || (i == start || !source[i - 1].isLetterOrDigit())
            if (validStart) {
                val close = findClosingDelimiter(source, i + 2, end, delim, requireWordBoundaryAfter = ch == '_')
                if (close > i + 2) {
                    flushText()
                    result += MarkdownInline.Bold(parseInlineRange(source, i + 2, close))
                    i = close + 2
                    continue
                }
            }
        }

        // Italic *text* or intraword-safe _text_.
        if (ch == '*' || ch == '_') {
            val validStart = (i + 1 < end && !source[i + 1].isWhitespace() && source[i + 1] != ch) &&
                (ch == '*' || i == start || !source[i - 1].isLetterOrDigit())
            if (validStart) {
                val close = findClosingSingleMarker(source, i + 1, end, ch)
                if (close > i + 1) {
                    flushText()
                    result += MarkdownInline.Italic(parseInlineRange(source, i + 1, close))
                    i = close + 1
                    continue
                }
            }
        }

        text.append(ch)
        i++
    }

    flushText()
    return result
}

private fun findClosingBackticks(source: String, start: Int, end: Int, count: Int): Int {
    var i = start
    while (i < end) {
        if (source[i] == '`') {
            var run = 0
            while (i + run < end && source[i + run] == '`') run++
            if (run == count) return i
            i += run
        } else {
            i++
        }
    }
    return -1
}

private fun findClosingDelimiter(
    source: String,
    start: Int,
    end: Int,
    delim: String,
    requireWordBoundaryAfter: Boolean = false,
): Int {
    var i = start
    while (i + delim.length <= end) {
        val ch = source[i]
        if (ch == '\\' && i + 1 < end) {
            i += 2
            continue
        }
        if (ch == '`') {
            var ticks = 0
            while (i + ticks < end && source[i + ticks] == '`') ticks++
            val close = findClosingBackticks(source, i + ticks, end, ticks)
            i = if (close >= 0) close + ticks else i + ticks
            continue
        }
        if (source.regionMatches(i, delim, 0, delim.length)) {
            if (delim == "**" && i + 2 < end && source[i + 2] == '*') {
                i++
                continue
            }
            val afterIndex = i + delim.length
            val boundaryOk = !requireWordBoundaryAfter || afterIndex >= end || !source[afterIndex].isLetterOrDigit()
            if (boundaryOk && i > start && !source[i - 1].isWhitespace()) {
                return i
            }
        }
        i++
    }
    return -1
}

private fun findClosingSingleMarker(source: String, start: Int, end: Int, marker: Char): Int {
    var i = start
    while (i < end) {
        val ch = source[i]
        if (ch == '\\' && i + 1 < end) {
            i += 2
            continue
        }
        if (ch == '`') {
            var ticks = 0
            while (i + ticks < end && source[i + ticks] == '`') ticks++
            val close = findClosingBackticks(source, i + ticks, end, ticks)
            i = if (close >= 0) close + ticks else i + ticks
            continue
        }
        if (ch == marker) {
            // Skip double marker (e.g. ** inside italic or nested bold).
            if (i + 1 < end && source[i + 1] == marker) {
                i += 2
                continue
            }
            val prevNotSpace = i > start && !source[i - 1].isWhitespace()
            val boundaryOk = marker == '*' || i + 1 >= end || !source[i + 1].isLetterOrDigit()
            if (prevNotSpace && boundaryOk) return i
        }
        i++
    }
    return -1
}

private fun tryParseLink(source: String, start: Int, end: Int): Pair<MarkdownInline.Link, Int>? {
    var i = start + 1
    var bracketDepth = 1
    var labelEnd = -1
    while (i < end) {
        val ch = source[i]
        if (ch == '\\' && i + 1 < end) {
            i += 2
            continue
        }
        if (ch == '`') {
            var ticks = 0
            while (i + ticks < end && source[i + ticks] == '`') ticks++
            val close = findClosingBackticks(source, i + ticks, end, ticks)
            i = if (close >= 0) close + ticks else i + ticks
            continue
        }
        if (ch == '[') {
            bracketDepth++
        } else if (ch == ']') {
            bracketDepth--
            if (bracketDepth == 0) {
                labelEnd = i
                break
            }
        }
        i++
    }
    if (labelEnd < 0 || labelEnd + 1 >= end || source[labelEnd + 1] != '(') return null

    var urlCursor = labelEnd + 2
    var parenDepth = 1
    var urlEnd = -1
    while (urlCursor < end) {
        val ch = source[urlCursor]
        if (ch == '\\' && urlCursor + 1 < end) {
            urlCursor += 2
            continue
        }
        if (ch == '(') {
            parenDepth++
        } else if (ch == ')') {
            parenDepth--
            if (parenDepth == 0) {
                urlEnd = urlCursor
                break
            }
        }
        urlCursor++
    }
    if (urlEnd < 0) return null

    val url = source.substring(labelEnd + 2, urlEnd)
    if (url.isBlank()) return null
    val label = parseInlineRange(source, start + 1, labelEnd)
    if (label.isEmpty()) return null
    return MarkdownInline.Link(label = label, url = url) to (urlEnd + 1)
}

private fun coalesceText(nodes: List<MarkdownInline>): List<MarkdownInline> {
    if (nodes.isEmpty()) return nodes
    val merged = ArrayList<MarkdownInline>(nodes.size)
    for (node in nodes) {
        val normalized = when (node) {
            is MarkdownInline.Bold -> MarkdownInline.Bold(coalesceText(node.children))
            is MarkdownInline.Italic -> MarkdownInline.Italic(coalesceText(node.children))
            is MarkdownInline.Strike -> MarkdownInline.Strike(coalesceText(node.children))
            is MarkdownInline.Link -> MarkdownInline.Link(coalesceText(node.label), node.url)
            else -> node
        }
        val last = merged.lastOrNull()
        if (last is MarkdownInline.Text && normalized is MarkdownInline.Text) {
            merged[merged.lastIndex] = MarkdownInline.Text(last.value + normalized.value)
        } else {
            merged += normalized
        }
    }
    return merged
}

internal data class MarkdownProsePosition(val segment: Int, val range: TextMatchRange)

internal fun findMarkdownProsePosition(source: String, range: TextMatchRange): MarkdownProsePosition? {
    if (source.length > 32_768 || range.start < 0 || range.endExclusive > source.length || range.length <= 0) return null
    val startMark = '\uE000'
    val endMark = '\uE001'
    if (startMark in source || endMark in source) return null
    val marked = source.substring(0, range.start) + startMark +
        source.substring(range.start, range.endExclusive) + endMark + source.substring(range.endExclusive)
    val normal = markdownProseSegments(parseMarkdown(source))
    val tagged = markdownProseSegments(parseMarkdown(marked))
    // A marker can change Markdown parsing. Accept only identical rendered segments, with both markers
    // and the original matched characters still present in one segment (not an omitted URL or delimiter).
    if (tagged.map { it.replace("$startMark", "").replace("$endMark", "") } != normal) return null
    val segment = tagged.indexOfFirst { startMark in it && endMark in it }
    val selected = tagged.getOrNull(segment) ?: return null
    val start = selected.indexOf(startMark)
    val end = selected.indexOf(endMark)
    val original = source.substring(range.start, range.endExclusive).replace("\r\n", "\n").replace('\r', '\n')
    if (end <= start + 1 || selected.substring(start + 1, end) != original) return null
    return MarkdownProsePosition(segment, TextMatchRange(start, end - 1))
}

private fun markdownProseSegments(blocks: List<MarkdownBlock>): List<String> = buildList {
    fun List<MarkdownInline>.plain(): String = joinToString("") {
        when (it) {
            is MarkdownInline.Text -> it.value
            is MarkdownInline.Code -> it.value
            is MarkdownInline.Bold -> it.children.plain()
            is MarkdownInline.Italic -> it.children.plain()
            is MarkdownInline.Strike -> it.children.plain()
            is MarkdownInline.Link -> it.label.plain()
        }
    }
    blocks.forEach { block ->
        when (block) {
            is MarkdownBlock.Prose -> block.lines.joinToString("\n") { it.inlines.plain() }.takeIf { it.isNotEmpty() }?.let(::add)
            is MarkdownBlock.Table -> {
                block.headers.forEach { add(it.plain()) }
                block.rows.forEach { row -> row.forEach { add(it.plain()) } }
            }
            is MarkdownBlock.Code -> Unit
        }
    }
}
