package dev.bangent.app.data

import android.content.Context
import kotlinx.serialization.Serializable
import java.security.MessageDigest

@Serializable
internal data class ReadingPosition(val block: String, val offset: Int) {
    val index: Long? get() = blockIndex(block)
    val valid: Boolean get() = index != null && offset in -10_000_000..10_000_000

    companion object {
        private val key = Regex("^m(0|[1-9]\\d{0,14})(?::(?:\\d{1,6}|aborted|error))?$")
        fun blockIndex(block: String): Long? = key.matchEntire(block)?.groupValues?.get(1)?.toLong()
    }
}

internal class ReadingPositions(private val read: () -> String?, private val write: (String) -> Unit) {
    constructor(context: Context) : this(
        { context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null) },
        { context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY, it).apply() },
    )

    @Serializable
    private data class Entry(val scope: String, val revision: String, val position: ReadingPosition)

    fun load(scope: String, anchor: HistoryAnchor): ReadingPosition? = runCatching {
        entries().lastOrNull { it.scope == scope && it.revision == revision(anchor) }?.position
    }.getOrNull()

    fun save(scope: String, anchor: HistoryAnchor, position: ReadingPosition?) {
        if (position != null && !position.valid) return
        runCatching {
            val revision = revision(anchor)
            val entries = entries()
            val previous = entries.lastOrNull { it.scope == scope }
            if (previous == null && position == null || previous?.let { it.revision == revision && it.position == position } == true) return
            val remaining = entries.filterNot { it.scope == scope }
            val next = if (position == null) remaining else remaining + Entry(scope, revision, position)
            write(AppPreferences.json.encodeToString(next.takeLast(LIMIT)))
        }
    }

    private fun entries(): List<Entry> {
        val raw = read()?.takeIf { it.length <= 12_000 } ?: return emptyList()
        return runCatching { AppPreferences.json.decodeFromString<List<Entry>>(raw) }.getOrNull()
            ?.takeIf { it.size <= LIMIT }?.filter { it.position.valid && fingerprint.matches(it.scope) && fingerprint.matches(it.revision) }
            .orEmpty()
    }

    companion object {
        private const val PREFS = "bangent_reading"
        private const val KEY = "v1"
        private const val LIMIT = 32
        private val fingerprint = Regex("[0-9a-f]{64}")

        fun scope(origin: String, owner: String, session: String): String = digest(origin, owner, session)

        private fun revision(anchor: HistoryAnchor): String = digest(anchor.hostEpoch, anchor.traceEpoch)

        private fun digest(vararg fields: String): String = MessageDigest.getInstance("SHA-256")
            .digest(fields.joinToString("") { "${it.length}:$it" }.encodeToByteArray())
            .toHexString()
    }
}
