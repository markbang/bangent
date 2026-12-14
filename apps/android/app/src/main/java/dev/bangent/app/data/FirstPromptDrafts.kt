package dev.bangent.app.data

import java.security.MessageDigest

/** One signed-in client's local draft generations. A server string alone cannot identify an edit. */
internal class FirstPromptDrafts {
    sealed interface Change {
        data object Typing : Change
        data class Sending(val requestId: String) : Change
    }

    class Revision(draft: String) {
        private val fingerprint = digest(draft)
        var requestId: String? = null
        var maskedBy: Any? = null
        var change: Change? = null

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
        // A local change suspends the mask. A different editor, an edit during delivery or any write supersedes it.
        if (revision.maskedBy !== editor || revision.change is Change.Sending) return forget(sessionId)
        revision.change = if (empty) null else Change.Typing
    }

    fun sending(sessionId: String, editor: Any, requestId: String) {
        val revision = revisions[sessionId] ?: return
        val sending = Change.Sending(requestId)
        if (revision.maskedBy !== editor || (revision.change != Change.Typing && revision.change != sending)) {
            return forget(sessionId)
        }
        revision.change = sending
    }

    fun resolved(sessionId: String, editor: Any, requestId: String, confirmed: Boolean) {
        val revision = revisions[sessionId] ?: return
        if (revision.requestId == requestId) return forget(sessionId)
        if (revision.maskedBy !== editor || revision.change != Change.Sending(requestId)) return
        if (confirmed) revision.change = null else forget(sessionId)
    }

    fun savedRevision(sessionId: String): Revision? =
        revisions[sessionId]?.takeIf { it.requestId != null && it.change == null }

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
        if (revision !== savedAtStart || revision.change != null) return snapshot.draft
        val requestId = revision.requestId ?: return snapshot.draft
        if (requestId !in snapshot.view.promptReceipts) {
            revision.maskedBy = null
            return snapshot.draft
        }
        revision.maskedBy = editor
        return ""
    }

    fun forget(sessionId: String) {
        revisions.remove(sessionId)
    }

    fun clear() = revisions.clear()
}
