package dev.bangent.app.ui.chat

import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.core.content.FileProvider
import dev.bangent.app.data.ExportedMarkdown
import java.io.File
import java.io.IOException
import java.util.UUID
import java.util.concurrent.TimeUnit

class MarkdownFileProvider : FileProvider()

internal class MarkdownShare private constructor(private val file: File) {
    fun uri(context: Context): Uri = FileProvider.getUriForFile(context, "${context.packageName}.markdown", file)

    fun discard() {
        file.delete()
        file.parentFile?.delete()
    }

    companion object {
        private const val maxShares = 8
        private val lifetimeMs = TimeUnit.DAYS.toMillis(1)
        private val safeName = Regex("[\\p{L}\\p{N}][\\p{L}\\p{N}-]{0,119}\\.md")

        @Synchronized
        fun prune(cache: File) {
            val cutoff = System.currentTimeMillis() - lifetimeMs
            File(cache, "shared-markdown").listFiles()?.forEach { dir ->
                if (dir.lastModified() < cutoff) dir.deleteRecursively()
            }
        }

        @Synchronized
        fun prepare(cache: File, document: ExportedMarkdown): MarkdownShare {
            val root = File(cache, "shared-markdown")
            if (!safeName.matches(document.filename)) throw IOException("Invalid export name")
            prune(cache)
            if ((root.list()?.size ?: 0) >= maxShares) throw IOException("Export cache is full")
            val dir = File(root, UUID.randomUUID().toString())
            if (!dir.mkdirs()) throw IOException("Could not prepare the export")
            val result = MarkdownShare(File(dir, document.filename))
            try {
                result.file.writeText(document.text, Charsets.UTF_8)
                return result
            } catch (failure: Exception) {
                result.discard()
                throw failure
            }
        }
    }
}

internal fun markdownShareIntent(uri: Uri, filename: String, label: String): Intent {
    val target = Intent(Intent.ACTION_SEND)
        .setType("text/markdown")
        .apply { clipData = ClipData.newRawUri(filename, uri) }
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        .putExtra(Intent.EXTRA_STREAM, uri)
        .putExtra(Intent.EXTRA_SUBJECT, filename)
    return Intent.createChooser(target, label)
}
