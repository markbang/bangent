package dev.bangent.app.data

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull

fun JsonObject.string(key: String): String? = (this[key] as? JsonPrimitive)?.contentOrNull

fun JsonObject.int(key: String): Int? = (this[key] as? JsonPrimitive)?.intOrNull

fun JsonObject.long(key: String): Long? = (this[key] as? JsonPrimitive)?.longOrNull

fun JsonObject.bool(key: String): Boolean? = (this[key] as? JsonPrimitive)?.booleanOrNull

fun JsonObject.obj(key: String): JsonObject? = (this[key] as? JsonObject)

fun JsonObject.array(key: String): JsonArray? = (this[key] as? JsonArray)

fun JsonObject.stringList(key: String): List<String> =
    array(key)?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull } ?: emptyList()

fun JsonObject.with(key: String, value: JsonElement): JsonObject =
    JsonObject(toMutableMap().apply { put(key, value) })

fun JsonObject.without(key: String): JsonObject =
    JsonObject(toMutableMap().apply { remove(key) })

fun JsonArray.replace(index: Int, value: JsonElement): JsonArray =
    JsonArray(mapIndexed { i, element -> if (i == index) value else element })

fun JsonObject.text(): String = (this as? JsonPrimitive)?.contentOrNull ?: ""

fun JsonElement?.orEmptyObject(): JsonObject = this as? JsonObject ?: JsonObject(emptyMap())

fun JsonElement?.orEmptyArray(): JsonArray = this as? JsonArray ?: JsonArray(emptyList())

fun JsonNull.orNull(): JsonElement? = null

fun JsonObject.role(): String? = string("role")

fun JsonObject.contentBlocks(): List<JsonObject> =
    when (val content = this["content"]) {
        is JsonArray -> content.mapNotNull { it as? JsonObject }
        is JsonPrimitive -> listOf(JsonObject(mapOf("type" to JsonPrimitive("text"), "text" to content)))
        else -> emptyList()
    }

fun JsonObject.blockType(): String? = string("type")

fun JsonObject.blockText(): String = when (blockType()) {
    "thinking" -> string("thinking") ?: ""
    else -> string("text") ?: ""
}

/** Text inside a tool result payload, which may be a message, a content array or a bare string. */
fun toolResultText(element: JsonElement?): String {
    if (element == null || element is JsonNull) return ""
    val root = element as? JsonObject
    if (root == null) {
        return when (element) {
            is JsonPrimitive -> element.contentOrNull ?: ""
            is JsonArray -> element.joinToString("\n") { toolResultText(it) }
            else -> ""
        }
    }
    root["content"]?.let { content ->
        return when (content) {
            is JsonArray -> content.mapNotNull { part ->
                when (part) {
                    is JsonPrimitive -> part.contentOrNull
                    is JsonObject -> part.string("text") ?: part.string("content")
                    else -> null
                }
            }.joinToString("")
            is JsonPrimitive -> content.contentOrNull ?: ""
            else -> ""
        }
    }
    return root.string("text") ?: root.string("message") ?: root.string("output") ?: ""
}

fun toolArguments(element: JsonElement?): JsonObject = when (element) {
    is JsonObject -> element
    is JsonPrimitive -> runCatching { element.content.let { json.parseToJsonElement(it).jsonObject } }.getOrNull() ?: JsonObject(emptyMap())
    else -> JsonObject(emptyMap())
}

private val json = kotlinx.serialization.json.Json { ignoreUnknownKeys = true }

/** A short human summary of a tool call's arguments. */
fun toolSummary(name: String, args: JsonElement?): String {
    val obj = toolArguments(args)
    val value = obj.string("path")
        ?: obj.string("file_path")
        ?: obj.string("command")
        ?: obj.string("pattern")
        ?: obj.string("query")
        ?: obj.string("url")
        ?: obj.string("name")
        ?: return ""
    return value.lineSequence().firstOrNull()?.trim().orEmpty()
}

fun prettyJson(element: JsonElement?): String {
    if (element == null) return ""
    return runCatching { json.encodeToString(JsonElement.serializer(), element) }.getOrDefault(element.toString())
}
