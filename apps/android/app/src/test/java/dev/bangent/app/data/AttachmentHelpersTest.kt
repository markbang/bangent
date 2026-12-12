package dev.bangent.app.data

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.IOException
import java.io.InputStream

class AttachmentHelpersTest {
    @Test
    fun `isImageAttachment distinguishes raster images from documents and svg`() {
        assertTrue(isImageAttachment("photo.png", "image/png"))
        assertTrue(isImageAttachment("camera", "image/jpeg; charset=binary"))
        assertTrue(isImageAttachment("clip.webp", "application/octet-stream"))
        assertFalse(isImageAttachment("icon.svg", "image/svg+xml"))
        assertFalse(isImageAttachment("spec.pdf", "application/pdf"))
        assertFalse(isImageAttachment("config.json", "application/json"))
    }

    @Test
    fun `attachmentTypeLabel extracts concise uppercase badge from extension or mime type`() {
        assertEquals("PDF", attachmentTypeLabel("architecture.pdf", "application/pdf"))
        assertEquals("KT", attachmentTypeLabel("FilesScreen.kt", "text/plain"))
        assertEquals("JSON", attachmentTypeLabel("payload", "application/json"))
        assertEquals("JPG", attachmentTypeLabel("100001234", "image/jpeg"))
        assertEquals("FILE", attachmentTypeLabel("blob", "application/octet-stream"))
    }

    @Test
    fun `formatAttachmentSize formats byte, kilobyte, and megabyte ranges`() {
        assertEquals("0 B", formatAttachmentSize(0))
        assertEquals("840 B", formatAttachmentSize(840))
        assertEquals("14.0 KB", formatAttachmentSize(14 * 1024L))
        assertEquals("1.5 MB", formatAttachmentSize((1.5 * 1024 * 1024).toLong()))
    }

    @Test
    fun `clipboardImageFileName preserves meaningful names and replaces numeric or missing ids`() {
        assertEquals("screenshot.png", clipboardImageFileName("screenshot.png", "image/png"))
        assertEquals("diagram.jpg", clipboardImageFileName("diagram", "image/jpeg"))
        assertEquals("pasted-image.png", clipboardImageFileName(null, "image/png", index = 0))
        assertEquals("pasted-image-2.webp", clipboardImageFileName("1000048291", "image/webp", index = 1))
        assertEquals("pasted-image.gif", clipboardImageFileName("   ", "image/gif", index = 0))
    }

    @Test
    fun `pickedFileFromBytes isolates buffer, supports sliced reads, and assigns distinct ids`() = runTest {
        val original = byteArrayOf(10, 20, 30, 40, 50)
        val first = pickedFileFromBytes("pasted-image.png", "image/png", original)
        val second = pickedFileFromBytes("pasted-image.png", "image/png", original)
        original[0] = 99

        assertNotEquals(first.id, second.id)
        assertTrue(first.isImage)
        assertEquals(5L, first.size)
        assertArrayEquals(byteArrayOf(10, 20), first.read(0, 2))
        assertArrayEquals(byteArrayOf(30, 40, 50), first.read(2, 10))
        assertArrayEquals(ByteArray(0), first.read(5, 4))
    }

    @Test
    fun `picker measures real bytes at the inclusive limit and stops one byte over`() = runTest {
        val exact = SizedStream(MAX_ATTACHMENT_BYTES)
        val ready = inspectAttachment(1, { null }, { null }, open = { exact }) as AttachmentPick.Ready
        assertEquals(MAX_ATTACHMENT_BYTES, ready.file.size)
        assertEquals(MAX_ATTACHMENT_BYTES, exact.bytesRead)
        assertTrue(exact.closed)

        val huge = SizedStream(Long.MAX_VALUE)
        assertEquals(
            AttachmentPick.TooLarge(2, "large.bin"),
            inspectAttachment(2, { "large.bin" }, { null }, open = { huge }),
        )
        assertEquals(MAX_ATTACHMENT_BYTES + 1, huge.bytesRead)
        assertTrue(huge.closed)
    }

    @Test
    fun `picker reports provider failures but propagates cancellation and refuses a shortened slice`() = runTest {
        assertEquals(
            AttachmentPick.Unreadable(1, "bad.png"),
            inspectAttachment(1, { "bad.png" }, { "image/png" }, open = { throw SecurityException() }),
        )
        assertEquals(
            AttachmentPick.Unreadable(2, null),
            inspectAttachment(2, { throw IllegalStateException() }, { null }, open = { null }),
        )
        val canceled = CancellationException("canceled picker")
        assertEquals(canceled, runCatching {
            inspectAttachment(3, { "cancel" }, { null }, open = { throw canceled })
        }.exceptionOrNull())

        var source = byteArrayOf(1, 2, 3)
        val ready = inspectAttachment(4, { "changes" }, { null }, open = { ByteArrayInputStream(source) }) as AttachmentPick.Ready
        assertArrayEquals(byteArrayOf(2, 3), ready.file.read(1, 2))
        source = byteArrayOf(1, 2)
        assertTrue(runCatching { ready.file.read(1, 2) }.exceptionOrNull() is IOException)
    }

    private class SizedStream(private val size: Long) : InputStream() {
        var bytesRead = 0L
        var closed = false

        override fun read(): Int {
            if (bytesRead == size) return -1
            bytesRead++
            return 0
        }

        override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
            if (bytesRead == size) return -1
            return minOf(length.toLong(), size - bytesRead).toInt().also { bytesRead += it }
        }

        override fun close() { closed = true }
    }

    @Test
    fun `pickedFileFromBytes uploads cleanly through uploadAttachment`() = runTest {
        val payload = ByteArray(128) { (it * 3).toByte() }
        val file = pickedFileFromBytes("clip.png", "image/png", payload)
        val received = mutableListOf<Byte>()
        val api = object : UploadApi {
            override suspend fun begin(body: BeginUploadBody): UploadAnswerDto {
                assertEquals("clip.png", body.filename)
                assertEquals("image/png", body.mediaType)
                assertEquals(128L, body.size)
                return UploadAnswerDto(
                    UploadDto(
                        id = "u1",
                        filename = body.filename,
                        mediaType = body.mediaType,
                        size = body.size,
                        offset = 0L,
                    ),
                )
            }

            override suspend fun state(uploadId: String) = UploadAnswerDto(
                UploadDto(id = uploadId, size = 128L, offset = received.size.toLong()),
            )

            override suspend fun append(uploadId: String, chunk: ByteArray, offset: Long): ChunkAnswerDto {
                assertEquals(received.size.toLong(), offset)
                chunk.forEach { received += it }
                val done = if (received.size == payload.size) {
                    AttachmentDto(
                        id = "att-1",
                        filename = "clip.png",
                        mediaType = "image/png",
                        size = payload.size.toLong(),
                    )
                } else {
                    null
                }
                return ChunkAnswerDto(received.size.toLong(), done)
            }
        }

        val uploaded = uploadAttachment(api, file, pause = {})
        assertEquals("att-1", uploaded.id)
        assertArrayEquals(payload, received.toByteArray())
    }
}
