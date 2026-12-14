package dev.bangent.app.ui.components

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MarkdownParserTest {
    @Test
    fun `unclosed streaming code fence stays in Code block before and after closing`() {
        val headerOnly = parseMarkdown("Before:\n\n```kotlin")
        assertEquals(2, headerOnly.size)
        assertTrue(headerOnly[0] is MarkdownBlock.Prose)
        assertEquals(MarkdownBlock.Code(language = "kotlin", code = "", closed = false), headerOnly[1])

        val streaming = parseMarkdown("Before:\n\n```kotlin\nval x = 1\nval y = 2")
        assertEquals(2, streaming.size)
        assertEquals(
            MarkdownBlock.Code(language = "kotlin", code = "val x = 1\nval y = 2", closed = false),
            streaming[1],
        )

        val closed = parseMarkdown("Before:\n\n```kotlin\nval x = 1\nval y = 2\n```")
        assertEquals(2, closed.size)
        assertEquals(
            MarkdownBlock.Code(language = "kotlin", code = "val x = 1\nval y = 2", closed = true),
            closed[1],
        )
        assertEquals(streaming[0], closed[0])
        assertEquals((streaming[1] as MarkdownBlock.Code).language, (closed[1] as MarkdownBlock.Code).language)
        assertEquals((streaming[1] as MarkdownBlock.Code).code, (closed[1] as MarkdownBlock.Code).code)
    }

    @Test
    fun `nested four-backtick and tilde fences parse without premature closing`() {
        val source = """
            ````markdown
            ```kotlin
            val nested = true
            ```
            ````

            ~~~diff title="patch"
            -old
            +new
            ~~~
        """.trimIndent()

        val blocks = parseMarkdown(source)
        assertEquals(2, blocks.size)
        assertEquals(
            MarkdownBlock.Code(
                language = "markdown",
                code = "```kotlin\nval nested = true\n```",
                closed = true,
            ),
            blocks[0],
        )
        assertEquals(
            MarkdownBlock.Code(
                language = "diff",
                code = "-old\n+new",
                closed = true,
            ),
            blocks[1],
        )
    }

    @Test
    fun `diff and patch language detection is case insensitive`() {
        assertTrue(isDiffLanguage("diff"))
        assertTrue(isDiffLanguage("DIFF"))
        assertTrue(isDiffLanguage("patch"))
        assertTrue(isDiffLanguage(" Patch "))
        assertFalse(isDiffLanguage("kotlin"))
        assertFalse(isDiffLanguage(""))
    }

    @Test
    fun `gfm table parses alignments, escaped pipes, code pipes, and normalized rows`() {
        val source = """
            Intro line.

            | Column | Align | Value |
            | :--- | :---: | ---: |
            | **Key** | `a | b` | 42 |
            | Escaped \| pipe | *note* |
            | Extra | cell | kept | dropped |

            After table.
        """.trimIndent()

        val blocks = parseMarkdown(source)
        assertEquals(3, blocks.size)
        assertTrue(blocks[0] is MarkdownBlock.Prose)
        val table = blocks[1] as MarkdownBlock.Table
        assertEquals(listOf(TableAlign.Left, TableAlign.Center, TableAlign.Right), table.alignments)
        assertEquals(3, table.headers.size)
        assertEquals(3, table.rows.size)
        assertEquals(listOf(MarkdownInline.Bold(listOf(MarkdownInline.Text("Key")))), table.rows[0][0])
        assertEquals(listOf(MarkdownInline.Code("a | b")), table.rows[0][1])
        assertEquals(listOf(MarkdownInline.Text("Escaped | pipe")), table.rows[1][0])
        assertEquals(listOf(MarkdownInline.Italic(listOf(MarkdownInline.Text("note")))), table.rows[1][1])
        assertEquals(emptyList<MarkdownInline>(), table.rows[1][2])
        assertEquals(3, table.rows[2].size)
        assertEquals(listOf(MarkdownInline.Text("kept")), table.rows[2][2])
        assertTrue(blocks[2] is MarkdownBlock.Prose)
    }

    @Test
    fun `pipe lines without valid delimiter row stay prose`() {
        val source = """
            a | b
            not | delimiter
        """.trimIndent()
        val blocks = parseMarkdown(source)
        assertEquals(1, blocks.size)
        assertTrue(blocks[0] is MarkdownBlock.Prose)
    }

    @Test
    fun `inline markdown supports links, italic, strikethrough, and nested bold with code`() {
        val parsed = parseInlineMarkdown(
            "See **bold with `SessionSync.kt` and *italic***, ~~old `v1`~~, _note_, and [Bangent **docs**](https://bangent.dev/wiki_(v2)).",
        )
        assertEquals(
            listOf(
                MarkdownInline.Text("See "),
                MarkdownInline.Bold(
                    listOf(
                        MarkdownInline.Text("bold with "),
                        MarkdownInline.Code("SessionSync.kt"),
                        MarkdownInline.Text(" and "),
                        MarkdownInline.Italic(listOf(MarkdownInline.Text("italic"))),
                    ),
                ),
                MarkdownInline.Text(", "),
                MarkdownInline.Strike(
                    listOf(
                        MarkdownInline.Text("old "),
                        MarkdownInline.Code("v1"),
                    ),
                ),
                MarkdownInline.Text(", "),
                MarkdownInline.Italic(listOf(MarkdownInline.Text("note"))),
                MarkdownInline.Text(", and "),
                MarkdownInline.Link(
                    label = listOf(
                        MarkdownInline.Text("Bangent "),
                        MarkdownInline.Bold(listOf(MarkdownInline.Text("docs"))),
                    ),
                    url = "https://bangent.dev/wiki_(v2)",
                ),
                MarkdownInline.Text("."),
            ),
            parsed,
        )
    }

    @Test
    fun `intraword underscores and unclosed streaming markers stay intact`() {
        assertEquals(
            listOf(MarkdownInline.Text("keep snake_case_name and my__var__name intact")),
            parseInlineMarkdown("keep snake_case_name and my__var__name intact"),
        )
        assertEquals(
            listOf(MarkdownInline.Text("streaming **unfinished and `code")),
            parseInlineMarkdown("streaming **unfinished and `code"),
        )
    }

    @Test
    fun `headings preserve inline formatting`() {
        val blocks = parseMarkdown("## Update `MarkdownText.kt` for **streaming**")
        assertEquals(1, blocks.size)
        val prose = blocks[0] as MarkdownBlock.Prose
        assertEquals(1, prose.lines.size)
        val heading = prose.lines[0] as MarkdownLine.Heading
        assertEquals(2, heading.level)
        assertEquals(
            listOf(
                MarkdownInline.Text("Update "),
                MarkdownInline.Code("MarkdownText.kt"),
                MarkdownInline.Text(" for "),
                MarkdownInline.Bold(listOf(MarkdownInline.Text("streaming"))),
            ),
            heading.inlines,
        )
    }

    @Test
    fun `only exact session paths are chat links`() {
        val id = "12345678-90ab-4cde-8fab-1234567890ab"
        val path = "/s/$id"
        assertEquals(id, linkedChatId(path))
        assertEquals(id.uppercase(), linkedChatId("/s/${id.uppercase()}"))
        assertFalse(isSafeExternalUrl(path))
        for (target in listOf(
            "/s/1-2-3-4-5", "/s/${id.dropLast(1)}g", "/s/${id.replace("-", "")}", "/S/$id",
            "$path/", "$path?q=1", "$path#msg", " $path", "$path ", "/$path", "https://example.org$path", "/s%2F$id",
        )) {
            val link = parseInlineMarkdown("[来源对话]($target)").single() as MarkdownInline.Link
            assertEquals(target, null, linkedChatId(link.url))
        }
    }

    @Test
    fun `external url safety allows web and mailto schemes only`() {
        assertTrue(isSafeExternalUrl("https://bangent.dev/docs"))
        assertTrue(isSafeExternalUrl("http://192.168.1.20:3000"))
        assertTrue(isSafeExternalUrl("mailto:owner@example.com"))
        assertFalse(isSafeExternalUrl("javascript:alert(1)"))
        assertFalse(isSafeExternalUrl("file:///etc/passwd"))
        assertFalse(isSafeExternalUrl("https://"))
        assertFalse(isSafeExternalUrl("https://bad url.com"))
        assertFalse(isSafeExternalUrl(""))
    }
    @org.junit.Test
    fun `saved Markdown maps the exact visible occurrence and never maps a hidden link target`() {
        val raw = "[needle](https://example.test/needle) and **needle**"
        val visible = raw.lastIndexOf("needle")
        val hidden = raw.indexOf("needle", 10)
        val range = dev.bangent.app.data.TextMatchRange(visible, visible + 6)
        val mapped = findMarkdownProsePosition(raw, range)
        org.junit.Assert.assertEquals(dev.bangent.app.data.TextMatchRange(11, 17), mapped?.range)
        org.junit.Assert.assertNull(findMarkdownProsePosition(raw, dev.bangent.app.data.TextMatchRange(hidden, hidden + 6)))
    }
}
