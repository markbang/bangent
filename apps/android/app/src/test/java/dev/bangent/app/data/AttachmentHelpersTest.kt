package dev.bangent.app.data

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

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
