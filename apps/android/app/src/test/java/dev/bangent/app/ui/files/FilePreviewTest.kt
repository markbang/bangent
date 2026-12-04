package dev.bangent.app.ui.files

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FilePreviewTest {
    @Test
    fun `classifyPreview maps markdown, diff, code, html, svg, and plain text natively`() {
        val md = classifyPreview("docs/README.md", "text/plain; charset=utf-8", "# Title\n\nBody".toByteArray())
        assertTrue(md is PreviewClassification.Text)
        val mdResult = (md as PreviewClassification.Text).result
        assertEquals(TextPreviewKind.Markdown, mdResult.kind)
        assertEquals("markdown", mdResult.language)
        assertEquals(3, mdResult.totalLines)
        assertFalse(mdResult.truncated)

        val diff = classifyPreview("changes.patch", "text/plain", "--- a/a.kt\n+++ b/a.kt\n+val x = 1".toByteArray())
        val diffResult = (diff as PreviewClassification.Text).result
        assertEquals(TextPreviewKind.Diff, diffResult.kind)
        assertEquals("diff", diffResult.language)

        // HTML is rendered natively as inert source code, never via WebView.
        val html = classifyPreview("index.html", "text/html", "<h1>Bangent</h1>".toByteArray())
        val htmlResult = (html as PreviewClassification.Text).result
        assertEquals(TextPreviewKind.Code, htmlResult.kind)
        assertEquals("html", htmlResult.language)
        assertEquals("<h1>Bangent</h1>", htmlResult.text)

        val svg = classifyPreview("logo.svg", "image/svg+xml", "<svg></svg>".toByteArray())
        val svgResult = (svg as PreviewClassification.Text).result
        assertEquals(TextPreviewKind.Code, svgResult.kind)
        assertEquals("svg", svgResult.language)

        val makefile = classifyPreview("Makefile", "text/plain", "all:\n\techo ok\n".toByteArray())
        val makeResult = (makefile as PreviewClassification.Text).result
        assertEquals(TextPreviewKind.Code, makeResult.kind)
        assertEquals("makefile", makeResult.language)

        val plain = classifyPreview("notes.txt", "text/plain", "hello world".toByteArray())
        val plainResult = (plain as PreviewClassification.Text).result
        assertEquals(TextPreviewKind.Plain, plainResult.kind)
        assertNull(plainResult.language)
    }

    @Test
    fun `binary detection catches NUL and control-heavy payloads while preserving UTF-8 CJK and emoji`() {
        assertTrue(isLikelyBinary(byteArrayOf(0x41, 0x00, 0x42)))
        assertTrue(isLikelyBinary(ByteArray(100) { 0x03 }))

        val utf8 = "你好世界 — Bangent 原生查看器\t缩进\n支持 emoji 🎉 和代码 `val x = 1`\r\n".toByteArray(Charsets.UTF_8)
        assertFalse(isLikelyBinary(utf8))

        assertEquals(
            PreviewClassification.Binary,
            classifyPreview("fake.txt", "text/plain", byteArrayOf(0x50, 0x4B, 0x00, 0x04)),
        )
        assertEquals(
            PreviewClassification.Binary,
            classifyPreview("archive.tar", "application/octet-stream", byteArrayOf(0, 1, 2)),
        )
        assertEquals(
            PreviewClassification.Unsupported,
            classifyPreview("doc.pdf", "application/pdf", "%PDF-1.7\n".toByteArray()),
        )
        assertEquals(
            PreviewClassification.RasterImage,
            classifyPreview("diagram.png", "image/png", byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47)),
        )
    }

    @Test
    fun `truncatePreviewText bounds lines and chars cleanly without splitting UTF-16 surrogates`() {
        val empty = truncatePreviewText("")
        assertEquals("", empty.text)
        assertEquals(0, empty.shownLines)
        assertEquals(0, empty.totalLines)
        assertFalse(empty.truncated)

        val manyLines = (1..20).joinToString("\r\n") { "line $it" }
        val lineBounded = truncatePreviewText(manyLines, maxChars = 10_000, maxLines = 5)
        assertTrue(lineBounded.truncated)
        assertEquals(20, lineBounded.totalLines)
        assertEquals(5, lineBounded.shownLines)
        assertEquals("line 1\nline 2\nline 3\nline 4\nline 5", lineBounded.text)

        // Emoji "🚀" is a surrogate pair (2 UTF-16 chars). Slicing at index 3 must back off before the high surrogate.
        val withEmoji = "ab🚀cd"
        val charBounded = truncatePreviewText(withEmoji, maxChars = 3, maxLines = 10)
        assertTrue(charBounded.truncated)
        assertEquals("ab", charBounded.text)
        assertFalse(Character.isHighSurrogate(charBounded.text.last()))
    }

    @Test
    fun `formatFileSize formats bytes, kilobytes, and megabytes deterministically`() {
        assertEquals("0 B", formatFileSize(-5))
        assertEquals("512 B", formatFileSize(512))
        assertEquals("1.5 KB", formatFileSize(1536))
        assertEquals("2.0 MB", formatFileSize(2L * 1024L * 1024L))
    }
}
