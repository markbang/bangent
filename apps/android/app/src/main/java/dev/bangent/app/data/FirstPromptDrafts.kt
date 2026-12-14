package dev.bangent.app.data

import java.security.MessageDigest

/** One signed-in client's local draft generations. A server string alone cannot identify an edit. */
internal class FirstPromptDrafts {
    class Revision(draft: String) {
        private val fingerprint = digest(draft)
        var requestId: String? = null
        var maskedBy: Any? = null
        var editing = false

        fun matches(draft: String): Boolean = fingerprint.contentEquals(digest(draft))

        private fun digest(text: String) = MessageDigest.getInstance("SHA-256").digest(text.encodeToByteArray())
    }

    private val revisions = linkedMapOf<String, Revision>()

    fun beginSave(sessionId: String, draft: String): Revision {
        forget(sessionId)
        if (revisions.size >= 32) revisions.remove(revisions.keys.first())
        return Revision(draft).also { revisions[sessionId] = it }
    }

    fun submitted(sessionId: String, saved: Revision?, draft: String, requestId: String) {
        if (saved != null && revisions[sessionId] === saved && saved.matches(draft)) saved.requestId = requestId
    }

    fun edited(sessionId: String, editor: Any, empty: Boolean) {
        val revision = revisions[sessionId] ?: return
        // Only the editor that saw the mask can return to it before a write. Starting any write replaces it.
        if (revision.maskedBy === editor) revision.editing = !empty else forget(sessionId)
    }

    fun savedRevision(sessionId: String): Revision? =
        revisions[sessionId]?.takeIf { it.requestId != null && !it.editing }

    fun restore(
        sessionId: String,
        snapshot: SnapshotDto,
        editor: Any? = null,
        savedAtStart: Revision? = savedRevision(sessionId),
    ): String {
        val revision = revisions[sessionId] ?: return snapshot.draft
        if (snapshot.session.id != sessionId || !revision.matches(snapshot.draft)) {
            forget(sessionId)
            return snapshot.draft
        }
        if (revision !== savedAtStart || revision.editing) return snapshot.draft
        val requestId = revision.requestId ?: return snapshot.draft
        if (requestId !in snapshot.view.promptReceipts) {
            revision.maskedBy = null
            return snapshot.draft
        }
        revision.maskedBy = editor
        return ""
    }

    fun resolved(sessionId: String, requestId: String) {
        if (revisions[sessionId]?.requestId == requestId) forget(sessionId)
    }

    fun forget(sessionId: String) {
        revisions.remove(sessionId)
    }

    fun clear() = revisions.clear()
}
