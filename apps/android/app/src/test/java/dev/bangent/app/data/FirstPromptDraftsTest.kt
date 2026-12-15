package dev.bangent.app.data

import org.junit.Assert.assertEquals
import org.junit.Test

class FirstPromptDraftsTest {
    private fun accepted(id: String) = SnapshotDto(
        session = SessionSummaryDto(id = id),
        draft = "same words",
        view = ViewDto(promptReceipts = listOf("request-$id")),
    )

    @Test
    fun `a superseded save or a receipt from a different session cannot claim the words`() {
        val drafts = FirstPromptDrafts()
        val old = drafts.beginSave("a", "same words")
        drafts.beginSave("a", "same words")
        drafts.submitted("a", old, "same words", "request-a")
        assertEquals("same words", drafts.restore("a", accepted("a")))

        val saved = drafts.beginSave("a", "same words")
        drafts.submitted("a", saved, "same words", "request-a")
        val other = accepted("a").copy(session = SessionSummaryDto(id = "b"))
        assertEquals("same words", drafts.restore("a", other))
    }

    @Test
    fun `the oldest of 33 chats restores normally even with its exact receipt`() {
        val drafts = FirstPromptDrafts()
        for (index in 1..33) {
            val id = index.toString()
            val saved = drafts.beginSave(id, "same words")
            drafts.submitted(id, saved, "same words", "request-$id")
        }
        assertEquals("same words", drafts.restore("1", accepted("1")))
        assertEquals("", drafts.restore("2", accepted("2")))
        assertEquals("", drafts.restore("33", accepted("33")))
    }
}
