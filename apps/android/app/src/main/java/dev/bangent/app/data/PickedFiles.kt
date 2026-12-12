package dev.bangent.app.data

import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.util.Locale

internal sealed interface AttachmentPick {
    data class Ready(val file: PickedFile) : AttachmentPick
    sealed interface Failure : AttachmentPick
    data class Unreadable(val index: Int, val name: String?) : Failure
    data class TooLarge(val index: Int, val name: String?) : Failure
}

internal suspend fun inspectPickedFile(context: Context, uri: Uri, index: Int): AttachmentPick = withContext(Dispatchers.IO) {
    val resolver = context.applicationContext.contentResolver
    inspectAttachment(
        index = index,
        displayName = {
            resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
                val column = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                if (column >= 0 && cursor.moveToFirst()) cursor.getString(column) else null
            }
        },
        mediaType = { resolver.getType(uri) },
        fallbackName = uri.lastPathSegment?.substringAfterLast('/'),
        open = { resolver.openInputStream(uri) },
    )
}

internal suspend fun inspectAttachment(
    index: Int,
    displayName: () -> String?,
    mediaType: () -> String?,
    fallbackName: String? = null,
    open: () -> InputStream?,
): AttachmentPick {
    var name: String? = null
    return try {
        name = displayName()?.takeUnless { it.isBlank() }
        val type = mediaType() ?: "application/octet-stream"
        val resolvedName = name ?: when {
            type.startsWith("image/", ignoreCase = true) -> clipboardImageFileName(fallbackName, type)
            !fallbackName.isNullOrBlank() -> fallbackName
            else -> "attachment-$index"
        }
        val size = (open() ?: throw IOException()).use { it.measureAttachment() }
        if (size > MAX_ATTACHMENT_BYTES) return AttachmentPick.TooLarge(index, name)
        AttachmentPick.Ready(PickedFile(resolvedName, type, size) { offset, length ->
            withContext(Dispatchers.IO) {
                try {
                    (open() ?: throw IOException()).use { it.readAttachmentSlice(offset, length) }
                } catch (failure: CancellationException) {
                    throw failure
                } catch (failure: RuntimeException) {
                    throw IOException(failure)
                }
            }
        })
    } catch (failure: CancellationException) {
        throw failure
    } catch (_: IOException) {
        AttachmentPick.Unreadable(index, name)
    } catch (_: RuntimeException) {
        AttachmentPick.Unreadable(index, name)
    }
}

private suspend fun InputStream.measureAttachment(): Long {
    val buffer = ByteArray(16 * 1024)
    var size = 0L
    while (size <= MAX_ATTACHMENT_BYTES) {
        currentCoroutineContext().ensureActive()
        val count = read(buffer, 0, minOf(buffer.size.toLong(), MAX_ATTACHMENT_BYTES + 1 - size).toInt())
        if (count < 0) break
        if (count > 0) size += count
        else if (read() < 0) break
        else size++
    }
    return size
}

private suspend fun InputStream.readAttachmentSlice(offset: Long, length: Int): ByteArray {
    var skipped = 0L
    while (skipped < offset) {
        currentCoroutineContext().ensureActive()
        val step = skip(offset - skipped)
        if (step > 0) skipped += step
        else if (read() < 0) throw IOException("Attachment shortened")
        else skipped++
    }
    val buffer = ByteArray(length)
    var size = 0
    while (size < length) {
        currentCoroutineContext().ensureActive()
        val step = read(buffer, size, length - size)
        if (step < 0) throw IOException("Attachment shortened")
        if (step > 0) size += step
        else {
            val byte = read()
            if (byte < 0) throw IOException("Attachment shortened")
            buffer[size++] = byte.toByte()
        }
    }
    return buffer
}

/** Inspects only [ClipDescription] so checking for clipboard images never triggers Android's paste toast. */
fun hasClipboardImageDescription(description: ClipDescription?): Boolean {
    if (description == null) return false
    for (i in 0 until description.mimeTypeCount) {
        val mime = description.getMimeType(i).lowercase(Locale.ROOT)
        if (mime.startsWith("image/")) return true
    }
    return false
}

/** True when the system clipboard advertises at least one image MIME type. */
fun hasClipboardImage(context: Context): Boolean = runCatching {
    val clipboard = context.getSystemService(ClipboardManager::class.java) ?: return false
    clipboard.hasPrimaryClip() && hasClipboardImageDescription(clipboard.primaryClipDescription)
}.getOrDefault(false)

/**
 * Extracts image items from the system clipboard and copies their bytes immediately (bounded to
 * [MAX_ATTACHMENT_BYTES] + 1) so transient clipboard URI grants cannot break a later send.
 */
fun readClipboardImages(context: Context): List<PickedFile> {
    val clipboard = context.getSystemService(ClipboardManager::class.java) ?: return emptyList()
    val clip = runCatching { clipboard.primaryClip }.getOrNull() ?: return emptyList()
    return readClipDataImages(context, clip)
}

internal fun readClipDataImages(context: Context, clip: ClipData): List<PickedFile> {
    val resolver = context.applicationContext.contentResolver
    val descriptionHasImage = hasClipboardImageDescription(clip.description)
    val result = mutableListOf<PickedFile>()
    for (i in 0 until clip.itemCount) {
        val uri = clip.getItemAt(i).uri ?: continue
        val resolvedType = runCatching { resolver.getType(uri) }.getOrNull()
        val mediaType = when {
            resolvedType != null && resolvedType.lowercase(Locale.ROOT).startsWith("image/") -> resolvedType
            descriptionHasImage -> firstImageMimeType(clip.description) ?: "image/png"
            else -> continue
        }
        val displayName = runCatching {
            resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
                if (cursor.moveToFirst()) {
                    cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                        .takeIf { it >= 0 && !cursor.isNull(it) }
                        ?.let { cursor.getString(it) }
                } else {
                    null
                }
            }
        }.getOrNull() ?: uri.lastPathSegment
        val bytes = runCatching {
            resolver.openInputStream(uri)?.use { stream ->
                stream.readBoundedBytes(MAX_ATTACHMENT_BYTES + 1L)
            }
        }.getOrNull() ?: continue
        if (bytes.isEmpty()) continue
        val fileName = clipboardImageFileName(displayName, mediaType, index = result.size)
        result += pickedFileFromBytes(name = fileName, mediaType = mediaType, bytes = bytes)
    }
    return result
}

private fun firstImageMimeType(description: ClipDescription?): String? {
    if (description == null) return null
    for (i in 0 until description.mimeTypeCount) {
        val mime = description.getMimeType(i).trim()
        if (mime.lowercase(Locale.ROOT).startsWith("image/") && mime != "image/*") {
            return mime
        }
    }
    return null
}

private fun java.io.InputStream.readBoundedBytes(maxBytes: Long): ByteArray {
    val limit = maxBytes.coerceAtMost(Int.MAX_VALUE.toLong()).toInt()
    val out = ByteArrayOutputStream()
    val buffer = ByteArray(16 * 1024)
    var total = 0
    while (total < limit) {
        val toRead = minOf(buffer.size, limit - total)
        val count = read(buffer, 0, toRead)
        if (count < 0) break
        out.write(buffer, 0, count)
        total += count
    }
    return out.toByteArray()
}
