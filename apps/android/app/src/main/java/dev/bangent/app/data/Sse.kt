package dev.bangent.app.data

data class SseEvent(val id: String?, val data: String)

/** Incremental `text/event-stream` parser: feed lines, receive a whole event on every blank line. */
class SseParser {
    private val data = StringBuilder()
    private var hasData = false
    private var lastEventId: String? = null

    fun feed(line: String): SseEvent? {
        val clean = line.removeSuffix("\r")
        if (clean.isEmpty()) return dispatch()
        if (clean.startsWith(":")) return null
        val colon = clean.indexOf(':')
        val field = if (colon == -1) clean else clean.substring(0, colon)
        var value = if (colon == -1) "" else clean.substring(colon + 1)
        if (value.startsWith(" ")) value = value.substring(1)
        when (field) {
            "data" -> {
                if (hasData) data.append('\n')
                data.append(value)
                hasData = true
            }
            "id" -> if (!value.contains('\u0000')) lastEventId = value
        }
        return null
    }

    private fun dispatch(): SseEvent? {
        if (!hasData) return null
        val event = SseEvent(lastEventId, data.toString())
        data.clear()
        hasData = false
        return event
    }
}
