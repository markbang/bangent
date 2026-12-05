package dev.bangent.app.data

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.yield
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

internal sealed interface MarkdownRead {
    data object Empty : MarkdownRead
    data class Complete(val document: ExportedMarkdown, val anchor: HistoryAnchor) : MarkdownRead
    data class Failed(val problem: HistoryProblem) : MarkdownRead
}

internal enum class MarkdownDelivery { Clipboard, ShareText, ShareFile }
internal enum class DeliveryResult { Issued, TooLarge, Failed }

internal class ExportedMarkdown internal constructor(val text: String, val filename: String) {
    fun deliver(destination: MarkdownDelivery, issue: (ExportedMarkdown) -> Unit): DeliveryResult {
        // Leave room in Android's shared Binder transaction buffer. File shares pass a URI instead.
        if (destination != MarkdownDelivery.ShareFile && text.length > 128 * 1024) return DeliveryResult.TooLarge
        return try {
            issue(this)
            DeliveryResult.Issued
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            DeliveryResult.Failed
        }
    }
}

internal data class MarkdownReadLimits(
    val pages: Int = 64,
    val bytes: Long = 8 * 1024 * 1024L,
    val timeMs: Long = 30_000,
)

internal suspend fun ApiClient.readCompleteMarkdown(
    sessionId: String,
    labels: MarkdownExportLabels = MarkdownExportLabels(),
    limits: MarkdownReadLimits = MarkdownReadLimits(),
): MarkdownRead = try {
    withTimeoutOrNull(limits.timeMs) {
        val budget = HistoryReadBudget(limits.bytes)
        val snapshot = savedSnapshot(sessionId, SavedProjection.Compact, budget)
        val anchor = snapshot.anchor(sessionId)
        val newest = snapshot.view.messages
        var before = snapshot.history.before
        if (newest.isEmpty()) {
            if (before != null) historyError()
            return@withTimeoutOrNull MarkdownRead.Empty
        }
        val pages = mutableListOf(newest)
        while (before != null) {
            if (pages.size >= limits.pages) historyError(HistoryProblem.Limit)
            val end = checkedHistoryEnd(before, anchor.hostEpoch)
            val page = savedHistoryPage(sessionId, before, anchor.traceEpoch, SavedProjection.Compact, budget)
            page.checkedBase(end, anchor.hostEpoch)
            before = page.before
            pages += page.messages
            yield()
        }
        withContext(Dispatchers.Default) {
            val messages = pages.asReversed().flatten()
            if (messages.any { it.role() !in savedRoles }) historyError()
            val timings = buildMap {
                for (message in messages) {
                    if (message.role() != "toolResult") continue
                    val id = message.string("toolCallId") ?: continue
                    val duration = snapshot.view.tools[id]?.long("durationMs") ?: continue
                    put(id, JsonObject(mapOf("durationMs" to JsonPrimitive(duration))))
                }
            }
            val title = snapshot.session.title
            val markdown = formatSessionMarkdown(title, ViewDto(messages = messages, tools = timings), labels = labels)
            if (markdown.toByteArray(Charsets.UTF_8).size > limits.bytes) historyError(HistoryProblem.Limit)
            currentCoroutineContext().ensureActive()
            MarkdownRead.Complete(ExportedMarkdown(markdown, exportMarkdownFilename(title)), anchor)
        }
    } ?: MarkdownRead.Failed(HistoryProblem.Limit)
} catch (failure: HistoryReadException) {
    MarkdownRead.Failed(failure.problem)
} catch (failure: AppFailure) {
    MarkdownRead.Failed(failure.historyProblem())
}

private val savedRoles = setOf("system", "user", "assistant", "toolResult", "bashExecution", "custom", "compactionSummary", "branchSummary")
