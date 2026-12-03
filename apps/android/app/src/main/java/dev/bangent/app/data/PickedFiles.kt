package dev.bangent.app.data

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.IOException

/** A document the system picker handed over, read slice by slice so a 10 MB file never sits in memory whole. */
fun pickedFile(context: Context, uri: Uri): PickedFile {
    val resolver = context.applicationContext.contentResolver
    var name = uri.lastPathSegment ?: "attachment"
    var size = -1L
    resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { cursor ->
        if (cursor.moveToFirst()) {
            cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME).takeIf { it >= 0 && !cursor.isNull(it) }?.let { name = cursor.getString(it) }
            cursor.getColumnIndex(OpenableColumns.SIZE).takeIf { it >= 0 && !cursor.isNull(it) }?.let { size = cursor.getLong(it) }
        }
    }
    if (size < 0) size = resolver.openAssetFileDescriptor(uri, "r")?.use { it.length }?.takeIf { it >= 0 } ?: 0
    val type = resolver.getType(uri) ?: "application/octet-stream"
    return PickedFile(name, type, size) { offset, length ->
        withContext(Dispatchers.IO) {
            val stream = resolver.openInputStream(uri) ?: throw IOException("Cannot open $name")
            stream.use {
                var skipped = 0L
                while (skipped < offset) {
                    val step = it.skip(offset - skipped)
                    if (step > 0) {
                        skipped += step
                    } else if (it.read() >= 0) {
                        skipped += 1
                    } else {
                        throw IOException("$name is shorter than it said.")
                    }
                }
                it.readNBytesCompat(length)
            }
        }
    }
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
