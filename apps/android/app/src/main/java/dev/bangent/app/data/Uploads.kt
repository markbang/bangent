package dev.bangent.app.data

import kotlinx.coroutines.delay

const val MAX_ATTACHMENT_BYTES = 10L * 1024 * 1024
const val MAX_ATTACHMENT_CHUNK_BYTES = 1024 * 1024
const val MAX_ATTACHMENTS = 20

/** The server calls an upload makes, so the resume logic runs against a fake in tests. */
interface UploadApi {
    suspend fun begin(body: BeginUploadBody): UploadAnswerDto
    suspend fun state(uploadId: String): UploadAnswerDto
    suspend fun append(uploadId: String, chunk: ByteArray, offset: Long): ChunkAnswerDto
}

fun ApiClient.uploads(sessionId: String): UploadApi = object : UploadApi {
    override suspend fun begin(body: BeginUploadBody) = beginUpload(sessionId, body)
    override suspend fun state(uploadId: String) = uploadState(sessionId, uploadId)
    override suspend fun append(uploadId: String, chunk: ByteArray, offset: Long) = appendUpload(sessionId, uploadId, chunk, offset)
}

/** A file picked for the next message: its name, type and size, and a way to read a slice of it. */
class PickedFile(
    val name: String,
    val mediaType: String,
    val size: Long,
    val read: suspend (offset: Long, length: Int) -> ByteArray,
) {
    val id: String = java.util.UUID.randomUUID().toString()
    val isImage: Boolean get() = isImageAttachment(name, mediaType)
}

/** In-memory attachment backed by an already-read byte buffer (e.g. clipboard images whose URI grant is transient). */
fun pickedFileFromBytes(name: String, mediaType: String, bytes: ByteArray): PickedFile {
    val snapshot = bytes.copyOf()
    return PickedFile(name = name, mediaType = mediaType, size = snapshot.size.toLong()) { offset, length ->
        val start = offset.toInt().coerceIn(0, snapshot.size)
        val end = (start + length).coerceIn(start, snapshot.size)
        snapshot.copyOfRange(start, end)
    }
}

private val rasterAttachmentTypes = setOf(
    "image/png",
    "image/jpeg",
    "image/jpg",
    "image/gif",
    "image/webp",
    "image/bmp",
    "image/heic",
    "image/heif",
)

private val rasterAttachmentExtensions = setOf(
    "png",
    "jpg",
    "jpeg",
    "gif",
    "webp",
    "bmp",
    "heic",
    "heif",
)

/** Whether a pending attachment should render a raster image thumbnail preview. */
fun isImageAttachment(name: String, mediaType: String): Boolean {
    val normalized = mediaType.substringBefore(';').trim().lowercase(java.util.Locale.ROOT)
    if (normalized in rasterAttachmentTypes) return true
    if (normalized.isNotEmpty() && normalized != "application/octet-stream") return false
    val ext = name.substringAfterLast('.', "").lowercase(java.util.Locale.ROOT)
    return ext.isNotEmpty() && ext != name.lowercase(java.util.Locale.ROOT) && ext in rasterAttachmentExtensions
}

/** Concise uppercase type badge for non-image attachment chips (e.g. PDF, JSON, TXT). */
fun attachmentTypeLabel(name: String, mediaType: String): String {
    val fileName = name.substringAfterLast('/').trim()
    val ext = fileName.substringAfterLast('.', "").trim()
    if (ext.isNotEmpty() && ext != fileName && ext.length <= 6 && ext.all { it.isLetterOrDigit() }) {
        return ext.uppercase(java.util.Locale.ROOT)
    }
    val normalized = mediaType.substringBefore(';').trim().lowercase(java.util.Locale.ROOT)
    return when (normalized) {
        "application/pdf" -> "PDF"
        "application/json" -> "JSON"
        "application/zip", "application/x-zip-compressed" -> "ZIP"
        "text/plain" -> "TXT"
        "text/markdown" -> "MD"
        "text/csv" -> "CSV"
        "text/html" -> "HTML"
        "image/jpeg" -> "JPG"
        "image/png" -> "PNG"
        "image/webp" -> "WEBP"
        "image/gif" -> "GIF"
        "application/octet-stream" -> "FILE"
        else -> {
            val rawSubtype = normalized.substringAfter('/', "")
            val subtype = rawSubtype.substringAfterLast('+').substringAfterLast('-')
            if (rawSubtype != "octet-stream" && subtype.isNotEmpty() && subtype.length <= 6 && subtype.all { it.isLetterOrDigit() }) {
                subtype.uppercase(java.util.Locale.ROOT)
            } else {
                "FILE"
            }
        }
    }
}

/** Compact human-readable byte size for pre-send attachment chips. */
fun formatAttachmentSize(bytes: Long): String {
    val safe = bytes.coerceAtLeast(0L)
    return when {
        safe < 1024L -> "$safe B"
        safe < 1024L * 1024L -> String.format(java.util.Locale.ROOT, "%.1f KB", safe / 1024.0)
        else -> String.format(java.util.Locale.ROOT, "%.1f MB", safe / (1024.0 * 1024.0))
    }
}

/** Synthesizes a clean file name for pasted clipboard images when the provider omits or obscures it. */
fun clipboardImageFileName(displayName: String?, mediaType: String, index: Int = 0): String {
    val ext = imageExtensionForMediaType(mediaType)
    val cleaned = displayName?.substringAfterLast('/')?.trim().orEmpty()
    val hasMeaningfulName = cleaned.isNotEmpty() && !cleaned.all { it.isDigit() }
    if (hasMeaningfulName) {
        return if ('.' in cleaned) cleaned else "$cleaned.$ext"
    }
    val suffix = if (index <= 0) "" else "-${index + 1}"
    return "pasted-image$suffix.$ext"
}

private fun imageExtensionForMediaType(mediaType: String): String =
    when (mediaType.substringBefore(';').trim().lowercase(java.util.Locale.ROOT)) {
        "image/jpeg", "image/jpg" -> "jpg"
        "image/webp" -> "webp"
        "image/gif" -> "gif"
        "image/bmp" -> "bmp"
        "image/heic" -> "heic"
        "image/heif" -> "heif"
        else -> "png"
    }

fun formatMegabytes(bytes: Long): String = String.format(java.util.Locale.ROOT, "%.1f MB", bytes / (1024.0 * 1024.0))

private const val CHUNK_ATTEMPTS = 5

/** A refused chunk (a 4xx the server will answer the same way again) is not worth retrying; a lost connection is. */
private fun worthRetrying(failure: Throwable): Boolean = when (failure) {
    is AppFailure.Http -> failure.status >= 500 || failure.status == 409 || failure.status == 429
    is AppFailure.Unauthorized -> false
    is AppFailure -> true
    else -> false
}

/**
 * Uploads [file] in chunks, resuming from wherever the server stopped. A dropped connection costs one chunk: the server's
 * offset is the truth, and a chunk it already has is answered, not written twice.
 */
suspend fun uploadAttachment(api: UploadApi, file: PickedFile, pause: suspend (Long) -> Unit = { delay(it) }): AttachmentDto {
    val begun = api.begin(BeginUploadBody(file.name.trim().ifEmpty { "attachment" }, file.mediaType.ifEmpty { "application/octet-stream" }, file.size))
    begun.attachment?.let { return it }
    val upload = begun.upload
    var offset = upload.offset
    var failures = 0
    while (true) {
        val end = minOf(offset + MAX_ATTACHMENT_CHUNK_BYTES, upload.size)
        val chunk = file.read(offset, (end - offset).toInt())
        try {
            val answer = api.append(upload.id, chunk, offset)
            answer.attachment?.let { return it }
            offset = answer.offset
            failures = 0
        } catch (failure: AppFailure) {
            if (!worthRetrying(failure) || ++failures > CHUNK_ATTEMPTS) throw failure
            pause(minOf(200L shl failures, 4000L))
            // An upload that is gone or already full may have finished with its reply lost: keep the offset so the last chunk goes
            // again and the server answers with the attachment.
            val serverOffset = try {
                api.state(upload.id).upload.offset
            } catch (failure: AppFailure) {
                if (failure is AppFailure.Unauthorized || (failure is AppFailure.Http && failure.status in setOf(401, 403))) throw failure
                null
            }
            if (serverOffset != null && serverOffset < upload.size) offset = serverOffset
        }
    }
}
