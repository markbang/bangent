package dev.bangent.app.data

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Test

class HistoryBackfillTest {
    @Test
    fun `backfills from the recent messages outward without changing their keys`() = runTest {
        var view = ViewDto(messages = listOf(message("Latest")))
        var before: String? = "rev:3"
        val latest = Transcript.blocks(view, cursorStart(before)).last().id
        val requests = mutableListOf<String>()

        backfillHistory(before, loadPage = { cursor ->
            requests += cursor
            when (cursor) {
                "rev:3" -> HistoryDto(listOf(message("Third")), "rev:2")
                "rev:2" -> HistoryDto(listOf(message("First"), message("Second")), null)
                else -> error("Unexpected history cursor: $cursor")
            }
        }) { page ->
            view = view.copy(messages = page.messages + view.messages)
            before = page.before
            assertEquals(latest, Transcript.blocks(view, cursorStart(before)).last().id)
        }

        assertEquals(listOf("rev:3", "rev:2"), requests)
        assertEquals(listOf("First", "Second", "Third", "Latest"), Transcript.blocks(view).map { (it as Block.User).text })
        assertEquals(null, before)
    }

    @Test
    fun `retries the same page after a lost connection and stops when the chat closes`() = runTest {
        val requests = mutableListOf<String>()
        val published = CompletableDeferred<HistoryDto>()
        val job = launch {
            backfillHistory("rev:2", loadPage = { cursor ->
                requests += cursor
                if (requests.size == 1) throw AppFailure.Unreachable
                HistoryDto(listOf(message("Earlier")), "rev:1")
            }) { published.complete(it) }
        }
        assertEquals("rev:1", published.await().before)
        job.cancelAndJoin()
        assertEquals(listOf("rev:2", "rev:2"), requests)
    }

    private fun message(text: String) = JsonObject(mapOf("role" to JsonPrimitive("user"), "content" to JsonPrimitive(text)))
}
