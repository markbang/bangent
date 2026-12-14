package dev.bangent.app.data

import java.security.MessageDigest

/** One signed-in client's local draft generations. A server string alone cannot identify an edit. */
internal class FirstPromptDrafts {
    class Revision(draft: String) {
        private val fingerprint = digest(draft)
        var requestId: String? = null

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
        if (saved == null || revisions[sessionId] !== saved || !saved.matches(draft)) {
            forget(sessionId)
            return
        }
        saved.requestId = requestId
    }

    fun restore(sessionId: String, snapshot: SnapshotDto): String {
        val revision = revisions[sessionId] ?: return snapshot.draft
        if (snapshot.session.id != sessionId || !revision.matches(snapshot.draft)) {
            forget(sessionId)
            return snapshot.draft
        }
        val requestId = revision.requestId ?: return snapshot.draft
        return if (requestId in snapshot.view.promptReceipts) "" else snapshot.draft
    }

    fun resolved(sessionId: String, requestId: String) {
        if (revisions[sessionId]?.requestId == requestId) forget(sessionId)
    }

    fun forget(sessionId: String) {
        revisions.remove(sessionId)
    }

    fun clear() = revisions.clear()
}
