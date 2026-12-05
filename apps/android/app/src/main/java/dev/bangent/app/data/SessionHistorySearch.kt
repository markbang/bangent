package dev.bangent.app.data

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

private const val searchRequestsPerSegment = 32
private const val searchHitsPerSegment = 256

@Serializable
internal data class HistorySearchBody(val query: String, val cursor: String?, val view: String)

@Serializable
internal enum class SavedField {
    @SerialName("text") Text,
    @SerialName("thinking") Thinking,
    @SerialName("tool-name") ToolName,
    @SerialName("tool-target") ToolTarget,
    @SerialName("tool-output") ToolOutput,
    @SerialName("tool-diff") ToolDiff,
    @SerialName("bash-command") BashCommand,
    @SerialName("bash-output") BashOutput,
    @SerialName("summary") Summary,
    @SerialName("note") Note,
}

@Serializable
internal data class HistorySearchHit(
    val messageIndex: Long,
    val contentIndex: Int,
    val matchIndex: Int,
    val offset: Int,
    val length: Int,
    val field: SavedField,
    val before: String,
    val toolCallId: String? = null,
) {
    fun checkedEnd(epoch: String): Long {
        val end = checkedHistoryEnd(before, epoch)
        if (messageIndex != end - 1 || contentIndex < 0 || matchIndex < 0 || offset < 0 || length <= 0 || offset > Int.MAX_VALUE - length) {
            historyError()
        }
        return end
    }
}

@Serializable
internal data class HistorySearchBatch(val hits: List<HistorySearchHit>, val next: String?, val traceEpoch: String)

internal enum class SearchPhase { Idle, Scanning, Paused, Complete, Refreshing, Retry, Failed }

internal sealed interface HistorySelection {
    data object None : HistorySelection
    data class Loading(val hit: HistorySearchHit) : HistorySelection
    data class Located(val location: SavedHistoryLocation) : HistorySelection
    data class Failed(val hit: HistorySearchHit, val problem: HistoryProblem) : HistorySelection
}

internal data class HistorySearchState(
    val query: String = "",
    val traceEpoch: String? = null,
    val phase: SearchPhase = SearchPhase.Idle,
    val segment: Int = 0,
    val hits: List<HistorySearchHit> = emptyList(),
    val selection: HistorySelection = HistorySelection.None,
    val problem: HistoryProblem? = null,
) {
    val noMatches: Boolean get() = phase == SearchPhase.Complete && segment == 0 && hits.isEmpty()
}

/** A single session, owned and called from the same UI dispatcher as [scope]. */
internal class SessionHistorySearch(
    private val api: ApiClient,
    private val sessionId: String,
    private val scope: CoroutineScope,
) {
    private data class Continuation(val next: String?, val overflow: List<HistorySearchHit>, val recent: List<String>)

    private val mutableState = MutableStateFlow(HistorySearchState())
    val state = mutableState.asStateFlow()
    private var anchor: HistoryAnchor? = null
    private var scan: Job? = null
    private var navigation: Job? = null
    private var continuation: Continuation? = null

    fun observeSnapshot(snapshot: HistoryAnchor?, replacement: Boolean = false) {
        require(snapshot == null || snapshot.sessionId == sessionId)
        if (snapshot == anchor && !replacement) return
        anchor = snapshot
        val current = state.value
        if (current.phase == SearchPhase.Refreshing && snapshot == null) return
        if (current.phase == SearchPhase.Idle || current.problem == HistoryProblem.InvalidQuery) return
        if (snapshot == null) refresh(current.query, HistoryProblem.Changed)
        else {
            stopJobs()
            mutableState.value = HistorySearchState(current.query, snapshot.traceEpoch, SearchPhase.Retry, problem = HistoryProblem.Changed)
        }
    }

    fun changeQuery(query: String) {
        if (query != state.value.query) start(query)
    }

    fun retry() {
        val current = state.value
        if (current.phase == SearchPhase.Retry || (current.phase == SearchPhase.Failed && current.problem != HistoryProblem.InvalidQuery)) {
            start(current.query)
        }
    }

    private fun start(query: String) {
        stopJobs()
        val current = anchor
        when {
            query.length > 256 || query.hasUnpairedSurrogate() -> {
                mutableState.value = HistorySearchState(query, phase = SearchPhase.Failed, problem = HistoryProblem.InvalidQuery)
            }
            query.trimSearchQuery().isEmpty() -> mutableState.value = HistorySearchState(query)
            current == null -> refresh(query, HistoryProblem.NotReady)
            else -> scanSegment(current, query, segment = 0, resume = null)
        }
    }

    fun continueSearch() {
        val current = state.value
        val resume = continuation ?: return
        val version = anchor ?: return
        if (current.phase != SearchPhase.Paused) return
        stopJobs()
        scanSegment(version, current.query, current.segment + 1, resume)
    }

    fun select(hit: HistorySearchHit) {
        val current = state.value
        val version = anchor ?: return
        if (current.traceEpoch != version.traceEpoch || hit !in current.hits) return
        navigation?.cancel()
        mutableState.value = current.copy(selection = HistorySelection.Loading(hit))
        navigation = scope.launch {
            try {
                val location = api.locateSavedHit(version, current.query, hit)
                currentCoroutineContext().ensureActive()
                mutableState.value = state.value.copy(selection = HistorySelection.Located(location))
            } catch (failure: AppFailure) {
                currentCoroutineContext().ensureActive()
                val problem = failure.historyProblem()
                if (problem.needsSnapshot()) refresh(current.query, problem)
                else mutableState.value = state.value.copy(selection = HistorySelection.Failed(hit, problem))
            } catch (failure: HistoryReadException) {
                currentCoroutineContext().ensureActive()
                mutableState.value = state.value.copy(selection = HistorySelection.Failed(hit, failure.problem))
            }
        }
    }

    fun leaveLocation() {
        navigation?.cancel()
        mutableState.value = state.value.copy(selection = HistorySelection.None)
    }

    fun cancel() {
        stopJobs()
        mutableState.value = HistorySearchState()
    }

    private fun stopJobs() {
        scan?.cancel()
        navigation?.cancel()
        scan = null
        navigation = null
        continuation = null
    }

    private fun refresh(query: String, reason: HistoryProblem) {
        stopJobs()
        anchor = null
        mutableState.value = HistorySearchState(query, phase = SearchPhase.Refreshing, problem = reason)
        scan = scope.launch {
            try {
                val fresh = api.savedSnapshot(sessionId, SavedProjection.Summary, HistoryReadBudget()).anchor(sessionId)
                currentCoroutineContext().ensureActive()
                anchor = fresh
                mutableState.value = HistorySearchState(query, fresh.traceEpoch, SearchPhase.Retry, problem = reason)
            } catch (failure: AppFailure) {
                failRefresh(query, failure.historyProblem())
            } catch (failure: HistoryReadException) {
                failRefresh(query, failure.problem)
            }
        }
    }

    private suspend fun failRefresh(query: String, problem: HistoryProblem) {
        currentCoroutineContext().ensureActive()
        mutableState.value = HistorySearchState(query, phase = SearchPhase.Failed, problem = problem)
    }

    private fun scanSegment(version: HistoryAnchor, query: String, segment: Int, resume: Continuation?) {
        mutableState.value = HistorySearchState(query, version.traceEpoch, SearchPhase.Scanning, segment, resume?.overflow.orEmpty())
        scan = scope.launch {
            try {
                if (resume == null) delay(140)
                var cursor = resume?.next
                if (resume != null && cursor == null) {
                    mutableState.value = state.value.copy(phase = SearchPhase.Complete)
                    return@launch
                }
                val recent = resume?.recent.orEmpty().toMutableList()
                repeat(searchRequestsPerSegment) {
                    currentCoroutineContext().ensureActive()
                    val batch = api.searchHistory(sessionId, query, cursor)
                    currentCoroutineContext().ensureActive()
                    if (batch.traceEpoch != version.traceEpoch) historyError(HistoryProblem.Changed)
                    val next = batch.next
                    if (batch.hits.size > searchHitsPerSegment || next != null && (next.isEmpty() || next.length > 2048 || next in recent)) historyError()
                    batch.hits.forEach { it.checkedEnd(version.traceEpoch) }
                    val hits = state.value.hits
                    val added = batch.hits.take(searchHitsPerSegment - hits.size)
                    val overflow = batch.hits.drop(added.size)
                    if (next != null) {
                        recent += next
                        if (recent.size > searchRequestsPerSegment) recent.removeAt(0)
                    }
                    cursor = next
                    val complete = cursor == null && overflow.isEmpty()
                    val pause = !complete && hits.size + added.size >= searchHitsPerSegment
                    if (pause) continuation = Continuation(cursor, overflow, recent)
                    mutableState.value = state.value.copy(
                        phase = when {
                            complete -> SearchPhase.Complete
                            pause -> SearchPhase.Paused
                            else -> SearchPhase.Scanning
                        },
                        hits = hits + added,
                    )
                    if (complete || pause) return@launch
                }
                continuation = Continuation(cursor, emptyList(), recent)
                mutableState.value = state.value.copy(phase = SearchPhase.Paused)
            } catch (failure: AppFailure) {
                failScan(query, failure.historyProblem())
            } catch (failure: HistoryReadException) {
                failScan(query, failure.problem)
            }
        }
    }

    private suspend fun failScan(query: String, problem: HistoryProblem) {
        currentCoroutineContext().ensureActive()
        if (problem.needsSnapshot()) refresh(query, problem)
        else {
            stopJobs()
            mutableState.value = HistorySearchState(query, phase = SearchPhase.Failed, problem = problem)
        }
    }
}

private fun HistoryProblem.needsSnapshot() = this == HistoryProblem.Changed || this == HistoryProblem.NotReady

internal fun String.trimSearchQuery() = trim { it in '\t'..'\r' || it == '\uFEFF' || Character.isSpaceChar(it) }

private fun String.hasUnpairedSurrogate(): Boolean {
    var i = 0
    while (i < length) {
        val char = this[i++]
        if (char.isHighSurrogate()) {
            if (i == length || !this[i++].isLowSurrogate()) return true
        } else if (char.isLowSurrogate()) return true
    }
    return false
}
