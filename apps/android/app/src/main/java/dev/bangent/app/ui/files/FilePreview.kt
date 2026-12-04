package dev.bangent.app.ui.files

import java.util.Locale

const val MAX_PREVIEW_CHARS = 100_000
const val MAX_PREVIEW_LINES = 1_500
private const val BINARY_PROBE_BYTES = 8_192

enum class TextPreviewKind {
    Code,
    Markdown,
    Diff,
    Plain,
}

data class TruncatedText(
    val text: String,
    val shownLines: Int,
    val totalLines: Int,
    val truncated: Boolean,
)

data class TextPreviewResult(
    val text: String,
    val kind: TextPreviewKind,
    val language: String?,
    val totalLines: Int,
    val shownLines: Int,
    val totalBytes: Int,
    val truncated: Boolean,
)

sealed interface PreviewClassification {
    data class Text(val result: TextPreviewResult) : PreviewClassification
    data object RasterImage : PreviewClassification
    data object Binary : PreviewClassification
    data object Unsupported : PreviewClassification
}

private val rasterMediaTypes = setOf(
    "image/png",
    "image/jpeg",
    "image/jpg",
    "image/gif",
    "image/webp",
    "image/bmp",
)

private val textApplicationMediaTypes = setOf(
    "application/json",
    "application/xml",
    "application/javascript",
    "application/x-javascript",
    "application/typescript",
    "application/yaml",
    "application/x-yaml",
    "application/toml",
    "application/x-sh",
    "application/x-shellscript",
    "application/sql",
    "image/svg+xml",
)

private val markdownExtensions = setOf("md", "markdown", "mdx")
private val diffExtensions = setOf("diff", "patch")
private val plainExtensions = setOf("txt", "text", "log")

private val extensionLanguages = mapOf(
    "kt" to "kotlin",
    "kts" to "kotlin",
    "java" to "java",
    "ts" to "typescript",
    "tsx" to "tsx",
    "js" to "javascript",
    "jsx" to "jsx",
    "mjs" to "javascript",
    "cjs" to "javascript",
    "py" to "python",
    "rs" to "rust",
    "go" to "go",
    "c" to "c",
    "h" to "c",
    "cc" to "cpp",
    "cpp" to "cpp",
    "cxx" to "cpp",
    "hpp" to "cpp",
    "cs" to "csharp",
    "rb" to "ruby",
    "php" to "php",
    "swift" to "swift",
    "sh" to "bash",
    "bash" to "bash",
    "zsh" to "zsh",
    "fish" to "fish",
    "json" to "json",
    "jsonc" to "json",
    "jsonl" to "json",
    "yaml" to "yaml",
    "yml" to "yaml",
    "toml" to "toml",
    "xml" to "xml",
    "html" to "html",
    "htm" to "html",
    "svg" to "svg",
    "css" to "css",
    "scss" to "scss",
    "less" to "less",
    "sql" to "sql",
    "graphql" to "graphql",
    "gql" to "graphql",
    "gradle" to "groovy",
    "groovy" to "groovy",
    "properties" to "properties",
    "ini" to "ini",
    "cfg" to "ini",
    "conf" to "conf",
    "env" to "env",
    "proto" to "protobuf",
    "dockerfile" to "dockerfile",
    "makefile" to "makefile",
    "mk" to "makefile",
    "md" to "markdown",
    "markdown" to "markdown",
    "mdx" to "markdown",
    "diff" to "diff",
    "patch" to "diff",
)

private val specialFileLanguages = mapOf(
    "dockerfile" to "dockerfile",
    "makefile" to "makefile",
    "gemfile" to "ruby",
    "podfile" to "ruby",
    "rakefile" to "ruby",
    "procfile" to "shell",
    "cmakelists.txt" to "cmake",
    "build" to "starlark",
    "workspace" to "starlark",
)

internal fun normalizeMediaType(mediaType: String): String =
    mediaType.substringBefore(';').trim().lowercase(Locale.ROOT)

internal fun isRasterImageMediaType(mediaType: String): Boolean =
    normalizeMediaType(mediaType) in rasterMediaTypes

internal fun isTextLikeMediaType(mediaType: String): Boolean {
    val normalized = normalizeMediaType(mediaType)
    return normalized.startsWith("text/") ||
        normalized in textApplicationMediaTypes ||
        normalized.endsWith("+json") ||
        normalized.endsWith("+xml")
}

/**
 * UTF-8 safe binary heuristic: flags any NUL byte or an excessive ratio (>30%) of
 * non-whitespace ASCII control characters within the first [BINARY_PROBE_BYTES] bytes.
 */
fun isLikelyBinary(bytes: ByteArray): Boolean {
    if (bytes.isEmpty()) return false
    val limit = minOf(bytes.size, BINARY_PROBE_BYTES)
    var suspicious = 0
    for (i in 0 until limit) {
        val v = bytes[i].toInt() and 0xFF
        if (v == 0) return true
        val isControl = (v in 1..8) || (v in 14..31) || v == 127
        if (isControl) suspicious++
    }
    return suspicious * 10 > limit * 3
}

/** Infers a concise display language label from [path] or [mediaType], or null for plain text. */
fun detectPreviewLanguage(path: String, mediaType: String): String? {
    val fileName = path.substringAfterLast('/').trim()
    val lowerName = fileName.lowercase(Locale.ROOT)
    specialFileLanguages[lowerName]?.let { return it }

    val ext = fileName.substringAfterLast('.', "").lowercase(Locale.ROOT)
    if (ext.isNotEmpty() && ext != lowerName) {
        if (ext in plainExtensions) return null
        extensionLanguages[ext]?.let { return it }
    }

    return when (normalizeMediaType(mediaType)) {
        "text/markdown" -> "markdown"
        "text/html" -> "html"
        "text/css" -> "css"
        "text/xml", "application/xml" -> "xml"
        "text/javascript", "application/javascript", "application/x-javascript" -> "javascript"
        "application/typescript" -> "typescript"
        "application/json" -> "json"
        "application/yaml", "application/x-yaml" -> "yaml"
        "application/toml" -> "toml"
        "text/x-diff", "text/x-patch" -> "diff"
        "image/svg+xml" -> "svg"
        else -> null
    }
}

internal fun detectTextPreviewKind(path: String, mediaType: String, language: String?): TextPreviewKind {
    val normalizedType = normalizeMediaType(mediaType)
    val fileName = path.substringAfterLast('/').trim()
    val ext = fileName.substringAfterLast('.', "").lowercase(Locale.ROOT)
    return when {
        normalizedType == "text/markdown" || ext in markdownExtensions || language == "markdown" ->
            TextPreviewKind.Markdown

        normalizedType == "text/x-diff" || normalizedType == "text/x-patch" || ext in diffExtensions || language == "diff" ->
            TextPreviewKind.Diff

        language != null -> TextPreviewKind.Code
        else -> TextPreviewKind.Plain
    }
}

/**
 * Safely bounds a decoded text file to [maxChars] and [maxLines], normalizing CRLF/CR line
 * endings and avoiding split UTF-16 surrogate pairs.
 */
fun truncatePreviewText(
    fullText: String,
    maxChars: Int = MAX_PREVIEW_CHARS,
    maxLines: Int = MAX_PREVIEW_LINES,
): TruncatedText {
    if (fullText.isEmpty()) {
        return TruncatedText(text = "", shownLines = 0, totalLines = 0, truncated = false)
    }
    val normalized = fullText.replace("\r\n", "\n").replace('\r', '\n')
    val totalLines = countLines(normalized)
    if (normalized.length <= maxChars && totalLines <= maxLines) {
        return TruncatedText(
            text = normalized,
            shownLines = totalLines,
            totalLines = totalLines,
            truncated = false,
        )
    }

    val safeCharLimit = maxChars.coerceAtLeast(1)
    val safeLineLimit = maxLines.coerceAtLeast(1)
    var end = 0
    var lines = 1
    while (end < normalized.length && end < safeCharLimit) {
        if (normalized[end] == '\n') {
            if (lines >= safeLineLimit) break
            lines++
        }
        end++
    }
    if (end > 0 && end < normalized.length && Character.isHighSurrogate(normalized[end - 1])) {
        end--
    }
    val sliced = normalized.substring(0, end)
    val shownLines = if (sliced.isEmpty()) 0 else countLines(sliced)
    return TruncatedText(
        text = sliced,
        shownLines = shownLines,
        totalLines = totalLines,
        truncated = end < normalized.length,
    )
}

private fun countLines(text: String): Int {
    if (text.isEmpty()) return 0
    var count = 1
    for (i in text.indices) {
        if (text[i] == '\n') count++
    }
    return count
}

/**
 * Classifies raw preview bytes from `/preview` into a native Compose rendering mode.
 * HTML and SVG are classified as inert source code for direct native rendering.
 */
fun classifyPreview(
    path: String,
    mediaType: String,
    bytes: ByteArray,
    maxChars: Int = MAX_PREVIEW_CHARS,
    maxLines: Int = MAX_PREVIEW_LINES,
): PreviewClassification {
    if (isRasterImageMediaType(mediaType)) {
        return PreviewClassification.RasterImage
    }
    if (isTextLikeMediaType(mediaType)) {
        if (isLikelyBinary(bytes)) return PreviewClassification.Binary
        val language = detectPreviewLanguage(path, mediaType)
        val kind = detectTextPreviewKind(path, mediaType, language)
        val truncated = truncatePreviewText(bytes.decodeToString(), maxChars = maxChars, maxLines = maxLines)
        return PreviewClassification.Text(
            TextPreviewResult(
                text = truncated.text,
                kind = kind,
                language = language,
                totalLines = truncated.totalLines,
                shownLines = truncated.shownLines,
                totalBytes = bytes.size,
                truncated = truncated.truncated,
            ),
        )
    }
    return if (isLikelyBinary(bytes)) {
        PreviewClassification.Binary
    } else {
        PreviewClassification.Unsupported
    }
}

/** Human-readable byte size for file viewer and attachment metadata strips. */
fun formatFileSize(bytes: Long): String {
    val safe = bytes.coerceAtLeast(0L)
    return when {
        safe < 1024L -> "$safe B"
        safe < 1024L * 1024L -> String.format(Locale.ROOT, "%.1f KB", safe / 1024.0)
        else -> String.format(Locale.ROOT, "%.1f MB", safe / (1024.0 * 1024.0))
    }
}
