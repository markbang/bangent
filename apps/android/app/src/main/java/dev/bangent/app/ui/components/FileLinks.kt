package dev.bangent.app.ui.components

import androidx.compose.runtime.staticCompositionLocalOf
import dev.bangent.app.data.ComposerModel

/**
 * How a reply turns a mentioned path into a link: only once the server says the session's project holds the file, so a path
 * Pi merely talked about stays plain text.
 */
class FileLinks(
    private val cwd: String,
    private val known: Map<String, Boolean>,
    val ask: (String) -> Unit,
    val open: (String) -> Unit,
) {
    /** The project-relative path [mention] names, whether or not it exists. */
    fun pathOf(mention: String): String? = ComposerModel.mentionedPath(mention, cwd)

    fun exists(path: String): Boolean? = known[path]
}

val LocalFileLinks = staticCompositionLocalOf<FileLinks?> { null }
