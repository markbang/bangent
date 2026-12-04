package dev.bangent.app.data

import kotlinx.coroutines.delay

/** Each request starts only after the more recent page has been published. */
internal suspend fun backfillHistory(
    initial: String?,
    loadPage: suspend (String) -> HistoryDto,
    publish: (HistoryDto) -> Unit,
) {
    var before = initial ?: return
    var pause = 250L
    while (true) {
        delay(pause)
        val page = try {
            loadPage(before)
        } catch (failure: AppFailure) {
            if (failure == AppFailure.Unauthorized ||
                failure is AppFailure.Http && failure.status in 400..499 && failure.status !in setOf(408, 429)
            ) {
                throw failure
            }
            pause = (pause * 2).coerceAtMost(15_000)
            continue
        }
        if (page.messages.isEmpty() || cursorStart(before) != cursorStart(page.before) + page.messages.size) {
            throw AppFailure.Network("The server sent an invalid history page.")
        }
        publish(page)
        before = page.before ?: return
        pause = 250L
    }
}
