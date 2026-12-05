package dev.bangent.app.data

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MarkdownExportTest {
    @Test
    fun `fenceCode uses backtick fence strictly longer than embedded runs`() {
        assertEquals("```kotlin\nval x = 1\n```", fenceCode("val x = 1\n", "kotlin"))
        assertEquals("````md\n```ts\nconst a = 1\n```\n````", fenceCode("```ts\nconst a = 1\n```", "md"))
        assertEquals("`````txtbad\n````nested````\n`````", fenceCode("````nested````", "txt`bad"))
        assertEquals("```sh\n```", fenceCode("", "sh"))
    }

    @Test
    fun `closeUnclosedFence closes dangling fences while preserving nested ones`() {
        assertEquals("```kt\nfun main() {}\n```", closeUnclosedFence("```kt\nfun main() {}"))
        assertEquals("~~~\nunclosed tilde\n~~~", closeUnclosedFence("~~~\nunclosed tilde"))
        val nested = "````md\n```sh\necho hi\n```\n````"
        assertEquals(nested, closeUnclosedFence(nested))
        val unclosedNested = "````md\n```sh\necho hi\n```"
        assertEquals("$unclosedNested\n````", closeUnclosedFence(unclosedNested))
    }

    @Test
    fun `exportMarkdownFilename keeps unicode, avoids reserved names, and sanitizes paths`() {
        assertEquals("修复-android-下拉刷新.md", exportMarkdownFilename("修复 Android 下拉刷新!"))
        assertEquals("release-checklist.md", exportMarkdownFilename("Release Checklist.md"))
        assertEquals("conversation.md", exportMarkdownFilename("   "))
        assertEquals("conversation.md", exportMarkdownFilename("CON"))
        assertEquals("conversation.md", exportMarkdownFilename("com1"))
        val longTitle = "a".repeat(120)
        val slugged = exportMarkdownFilename(longTitle)
        assertTrue(slugged.endsWith(".md"))
        assertTrue(slugged.removeSuffix(".md").length <= 80)
    }

    @Test
    fun `sanitizeMarkdownText redacts credentials, cookies, tokens, internal URLs, and host paths`() {
        val raw = """
            -----BEGIN OPENSSH PRIVATE KEY-----
            b3BlbnNzaC1rZXktdjEAAAAABG5vbmU=
            -----END OPENSSH PRIVATE KEY-----
            Cookie: bangent_session=sess_secret_12345; bangent_csrf=csrf_secret_999
            Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature12345
            {"api_key": "sk-proj-abcdefghijklmno12345", "password": "hunter2-secret"}
            SANDBOX_TOKEN=tok_super_secret_value
            GitHub: ghp_1234567890abcdefghij1234567890
            Internal: http://agent:4000/rpc http://sandbox:8080/run http://127.0.0.1:3000/api http://192.168.1.20:3000/health http://api.svc.cluster.local/v1
            Public: https://github.com/markbang/bangent
            Paths: /home/bangbang/bangent/.env /workspace/secret.txt /data/agent/auth.json C:\Users\bang\secrets.txt
            Relative: src/chat/export-markdown.ts
        """.trimIndent()

        val cleaned = sanitizeMarkdownText(raw)

        assertTrue(cleaned.contains("[redacted-private-key]"))
        assertFalse(cleaned.contains("b3BlbnNzaC1rZXktdjE"))
        assertFalse(cleaned.contains("sess_secret_12345"))
        assertFalse(cleaned.contains("csrf_secret_999"))
        assertFalse(cleaned.contains("signature12345"))
        assertFalse(cleaned.contains("sk-proj-abcdefghijklmno12345"))
        assertFalse(cleaned.contains("hunter2-secret"))
        assertFalse(cleaned.contains("tok_super_secret_value"))
        assertFalse(cleaned.contains("ghp_1234567890abcdefghij1234567890"))
        assertFalse(cleaned.contains("http://agent:4000"))
        assertFalse(cleaned.contains("http://sandbox:8080"))
        assertFalse(cleaned.contains("http://127.0.0.1:3000"))
        assertFalse(cleaned.contains("http://192.168.1.20:3000"))
        assertFalse(cleaned.contains("api.svc.cluster.local"))
        assertTrue(cleaned.contains("[redacted-url]"))
        assertFalse(cleaned.contains("/home/bangbang"))
        assertFalse(cleaned.contains("/workspace/secret.txt"))
        assertFalse(cleaned.contains("/data/agent/auth.json"))
        assertFalse(cleaned.contains("""C:\Users\bang"""))
        assertTrue(cleaned.contains("[redacted-path]"))
        assertTrue(cleaned.contains("https://github.com/markbang/bangent"))
        assertTrue(cleaned.contains("src/chat/export-markdown.ts"))
    }

    @Test
    fun `formatSessionMarkdown renders clean turns, concise tool summaries, bash blocks, and skips metrics`() {
        val tool = ToolStep(
            key = "m1:0",
            id = "call-1",
            name = "edit",
            args = JsonObject(mapOf("path" to JsonPrimitive("src/App.kt"))),
            status = StepStatus.Done,
            diff = "--- a/src/App.kt\n+++ b/src/App.kt\n-old\n+new1\n+new2",
            durationMs = 420,
        )
        val blocks = listOf(
            Block.User(
                id = "m0",
                text = "Check `http://localhost:3000` and fix\n```kt\nval a = 1",
                images = listOf(UserImage("image/png", "AAAA")),
            ),
            Block.Trace(
                id = "trace-m1:0",
                items = listOf(
                    TraceItem.Tool(tool),
                    TraceItem.Message(MessageStep("m1:1", "Updated file safely.")),
                ),
            ),
            Block.Text(id = "m1:2", text = "All done.", streaming = false),
            Block.Metrics(id = "metrics-m1:2", metrics = TurnMetrics(durationMs = 1500, tokens = 320, cost = 0.01)),
            Block.Bash(
                id = "m2",
                command = "echo ```hi```",
                output = "hi\n",
                exitCode = 1,
                running = false,
                cancelled = false,
            ),
            Block.Summary(id = "m3", kind = SummaryKind.Compacted, text = "Compacted summary"),
            Block.Note(id = "m4", kind = NoteKind.Stopped, text = ""),
        )

        val md = formatSessionMarkdown(title = "## Debug /home/dev/app", blocks = blocks)

        assertTrue(md.startsWith("# Debug [redacted-path]\n\n"))
        assertTrue(md.contains("## You\n\nCheck `[redacted-url]` and fix\n```kt\nval a = 1\n```\n\n_1 image attached_"))
        assertTrue(md.contains("## Assistant\n\n**Tools**\n- `edit` `src/App.kt` (done, +2 / -1, 420ms)\n\nUpdated file safely.\n\nAll done."))
        assertTrue(md.contains("## Command\n\n````sh\necho ```hi```\n````\n\n```\nhi\n```\n\n_Exit 1_"))
        assertTrue(md.contains("## Earlier messages compacted\n\nCompacted summary"))
        assertTrue(md.contains("> Stopped"))
        assertFalse(md.contains("320"))
        assertFalse(md.contains("0.01"))
        assertTrue(md.endsWith("\n"))
    }
}
