package dev.bangent.app.data

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay

/**
 * Sending one submission (a prompt or a `!` command) until the server answers: the same rules as `packages/sdk/src/delivery.ts`.
 * The agent records every submission it takes under its request id (ADR 0031), so resending the same id is always safe.
 * `packages/sdk/test/delivery-scenarios.json` is the contract both clients' tests replay.
 */
val DELIVERY_BACKOFF_MS: List<Long> = listOf(500, 1000, 2000, 4000)

sealed interface Delivery<out T> {
    /** The server answered, or the session's receipts show the submission was taken; [answer] is null in the second case. */
    data class Delivered<T>(val answer: T?) : Delivery<T>

    /** The server read the submission and said no. The same submission would get the same answer. */
    data class Refused(val failure: AppFailure) : Delivery<Nothing>

    /** No answer after every attempt. The submission may or may not have been taken; resending the same id later is safe. */
    data class Undelivered(val failure: Throwable?) : Delivery<Nothing>
}

/**
 * A definite no: a 401, or a 4xx that carries the server's error body, except 408 and 429, which ask to try again later. A
 * 4xx without that body (its code is `http-<status>`) came from something in between and says nothing about the submission.
 */
fun isRefusal(failure: Throwable): Boolean = when (failure) {
    is AppFailure.Unauthorized -> true
    is AppFailure.Http -> failure.status == 401 ||
        (failure.status in 400..499 && failure.status != 408 && failure.status != 429 && !failure.code.startsWith("http-"))
    else -> false
}

suspend fun <T> deliver(
    backoff: List<Long> = DELIVERY_BACKOFF_MS,
    received: () -> Boolean = { false },
    sleep: suspend (Long) -> Unit = { delay(it) },
    attempt: suspend () -> T,
): Delivery<T> {
    var last: Throwable? = null
    for (index in 0..backoff.size) {
        if (index > 0) sleep(backoff[index - 1])
        if (received()) return Delivery.Delivered(null)
        try {
            return Delivery.Delivered(attempt())
        } catch (failure: CancellationException) {
            throw failure
        } catch (failure: Throwable) {
            if (failure is AppFailure && isRefusal(failure)) {
                return if (received()) Delivery.Delivered(null) else Delivery.Refused(failure)
            }
            last = failure
        }
    }
    return if (received()) Delivery.Delivered(null) else Delivery.Undelivered(last)
}
