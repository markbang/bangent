package dev.bangent.app.ui.chat

/**
 * Tells which transcript rows arrived at the tail while the chat was open, so only those rise into place:
 * not the history shown on open, not rows loaded earlier above it, and not a row scrolling back into view.
 */
class Arrivals {
    private val known = HashSet<String>()
    private var seeded = false
    private var pending = emptySet<String>()

    /** [loaded] says the chat's history has landed; until then nothing is remembered or arriving. */
    fun next(ids: List<String>, loaded: Boolean): Set<String> {
        if (!seeded) {
            if (!loaded) return emptySet()
            known += ids
            seeded = true
            return emptySet()
        }
        val lastKnown = ids.indexOfLast { it in known }
        val fresh = ids.drop(lastKnown + 1).toSet()
        known += ids
        pending = fresh
        return fresh
    }

    /** True once for a row that just arrived; a row composed again later, e.g. scrolled back into view, gets false. */
    fun take(id: String): Boolean {
        if (id !in pending) return false
        pending = pending - id
        return true
    }
}
