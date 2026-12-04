package dev.bangent.app.data

import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.util.Locale

/** A document or photo the system picker handed over, read slice by slice so a 10 MB file never sits in memory whole. */
fun pickedFile(context: Context, uri: Uri): PickedFile {
    val resolver = context.applicationContext.contentResolver
    var name: String? = null
    var size = -1L
    resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { cursor ->
        if (cursor.moveToFirst()) {
            cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME).takeIf { it >= 0 && !cursor.isNull(it) }?.let { name = cursor.getString(it) }
            cursor.getColumnIndex(OpenableColumns.SIZE).takeIf { it >= 0 && !cursor.isNull(it) }?.let { size = cursor.getLong(it) }
        }
    }
    if (size < 0) size = resolver.openAssetFileDescriptor(uri, "r")?.use { it.length }?.takeIf { it >= 0 } ?: 0
    val type = resolver.getType(uri) ?: "application/octet-stream"
    val fallbackName = uri.lastPathSegment?.substringAfterLast('/')
    val resolvedName = when {
        !name.isNullOrBlank() -> name!!
        type.lowercase(Locale.ROOT).startsWith("image/") -> clipboardImageFileName(fallbackName, type)
        !fallbackName.isNullOrBlank() -> fallbackName
        else -> "attachment"
    }
    return PickedFile(resolvedName, type, size) { offset, length ->
        withContext(Dispatchers.IO) {
            val stream = resolver.openInputStream(uri) ?: throw IOException("Cannot open $resolvedName")
            stream.use {
                var skipped = 0L
                while (skipped < offset) {
                    val step = it.skip(offset - skipped)
                    if (step > 0) {
                        skipped += step
                    } else if (it.read() >= 0) {
                        skipped += 1
                    } else {
                        throw IOException("$resolvedName is shorter than it said.")
                    }
                }
                it.readNBytesCompat(length)
            }
        }
    }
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

private fun java.io.InputStream.readNBytesCompat(length: Int): ByteArray {
    val buffer = ByteArray(length)
    var read = 0
    while (read < length) {
        val step = read(buffer, read, length - read)
        if (step < 0) break
        read += step
    }
    return if (read == length) buffer else buffer.copyOf(read)
}
