package dev.bangent.app.data

/** Half-open character range `[start, endExclusive)` inside a searched text slot. */
data class TextMatchRange(
    val start: Int,
    val endExclusive: Int,
) {
    val length: Int get() = endExclusive - start
}

/** Collapsible ancestors that must expand before a match becomes visible. */
data class TranscriptSearchExpand(
    val blockId: String,
    val stepId: String? = null,
    val expandTrace: Boolean = false,
    val expandStep: Boolean = false,
    val expandSummary: Boolean = false,
    val expandDiff: Boolean = false,
    val codeBlockIndex: Int? = null,
)
