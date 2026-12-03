package dev.bangent.app.data

import kotlinx.coroutines.delay

const val MAX_ATTACHMENT_BYTES = 10L * 1024 * 1024
const val MAX_ATTACHMENT_CHUNK_BYTES = 1024 * 1024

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
)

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
            val serverOffset = runCatching { api.state(upload.id).upload.offset }.getOrNull()
            if (serverOffset != null && serverOffset < upload.size) offset = serverOffset
        }
    }
}
