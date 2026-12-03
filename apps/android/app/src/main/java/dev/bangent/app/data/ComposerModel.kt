package dev.bangent.app.data

/** The `@` token or `/` command ending at the caret, as the web composer reads it. */
data class Trigger(val kind: Kind, val start: Int, val end: Int, val query: String) {
    enum class Kind { Mention, Command }
}

data class ComposerItem(val id: String, val label: String, val insert: String, val detail: String? = null, val separated: Boolean = false)

/** Commands bangent runs itself; every other `/` command is Pi's and goes to Pi as a prompt. */
enum class BuiltinCommand(val command: String) {
    Model("model"), Thinking("thinking"), Compact("compact"), Fork("fork"), Clone("clone"), New("new");

    companion object {
        fun of(item: ComposerItem): BuiltinCommand? = entries.firstOrNull { item.id == "builtin:${it.command}" }
    }
}

data class ShellCommand(val command: String, val excludeFromContext: Boolean)

data class Edit(val value: String, val caret: Int)

object ComposerModel {
    const val MAX_MENTION_FILES = 50

    private val mentionPattern = Regex("""(^|\s)@([\w./-]*)$""")
    private val commandPattern = Regex("""^/([\w:.-]*)$""")

    /** A `/` command only starts a draft; an `@` token starts a line or follows whitespace. */
    fun detectTrigger(value: String, caret: Int): Trigger? {
        val before = value.substring(0, caret.coerceIn(0, value.length))
        commandPattern.find(before)?.let { return Trigger(Trigger.Kind.Command, 0, before.length, it.groupValues[1]) }
        val mention = mentionPattern.find(before) ?: return null
        val start = mention.range.first + mention.groupValues[1].length
        return Trigger(Trigger.Kind.Mention, start, before.length, mention.groupValues[2])
    }

    fun mentionItems(files: List<String>, query: String): List<ComposerItem> =
        files.filter { it.contains(query, ignoreCase = true) }.map { ComposerItem("file:$it", it, "@$it") }

    /** bangent's own commands, then Pi's, which never shadow them. */
    fun commandItems(piCommands: List<CommandDto>, query: String): List<ComposerItem> {
        val needle = query.lowercase()
        val items = BuiltinCommand.entries
            .filter { it.command.startsWith(needle) }
            .map { ComposerItem("builtin:${it.command}", "/${it.command}", "/${it.command}") }
            .toMutableList()
        var separated = items.isNotEmpty()
        for (command in piCommands) {
            val name = command.name
            if (BuiltinCommand.entries.any { it.command == name } || !name.lowercase().contains(needle)) continue
            items += ComposerItem("pi:$name", "/$name", "/$name", command.description, separated)
            separated = false
        }
        return items
    }

    /** A `!` draft is a command for the project's shell; `!!` keeps its output out of the model's context. */
    fun shellCommand(draft: String): ShellCommand? {
        val trimmed = draft.trim()
        if (!trimmed.startsWith("!")) return null
        val exclude = trimmed.startsWith("!!")
        val command = trimmed.substring(if (exclude) 2 else 1).trim()
        return if (command.isEmpty()) null else ShellCommand(command, exclude)
    }

    /** Replaces the trigger token with [insert] plus exactly one space; the caret lands after the space. */
    fun insertReference(value: String, trigger: Trigger, insert: String): Edit {
        val text = "$insert "
        val after = value.substring(trigger.end).removePrefix(" ")
        return Edit(value.substring(0, trigger.start) + text + after, trigger.start + text.length)
    }

    /** Removes the trigger token, so a command leaves the rest of the draft as it was. */
    fun removeTrigger(value: String, trigger: Trigger): Edit {
        val before = value.substring(0, trigger.start)
        val after = value.substring(trigger.end)
        val joined = if (before.isEmpty() || before.last().isWhitespace()) after.removePrefix(" ") else after
        return Edit(before + joined, before.length)
    }

    private val lineSuffix = Regex(""":\d+(?::\d+)?(?:-\d+)?$""")
    private val scheme = Regex("""^[a-z][a-z\d+.-]*:""", RegexOption.IGNORE_CASE)

    /** The project-relative path [mention] names, or null when it cannot name a file the viewer opens. */
    fun mentionedPath(mention: String, cwd: String): String? {
        val path = mention.trim().replace(lineSuffix, "")
        if (path.isEmpty() || path.any { it.isWhitespace() } || scheme.containsMatchIn(path)) return null
        val relative = if (cwd.isNotEmpty() && path.startsWith("$cwd/")) path.substring(cwd.length + 1) else path.removePrefix("./")
        return if (relative.startsWith("/")) null else relative
    }
}
