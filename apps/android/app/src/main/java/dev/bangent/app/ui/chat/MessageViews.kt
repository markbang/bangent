package dev.bangent.app.ui.chat

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.ExpandLess
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material.icons.outlined.Psychology
import androidx.compose.material.icons.outlined.Terminal
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.bangent.app.R
import dev.bangent.app.data.blockText
import dev.bangent.app.data.blockType
import dev.bangent.app.data.bool
import dev.bangent.app.data.contentBlocks
import dev.bangent.app.data.prettyJson
import dev.bangent.app.data.role
import dev.bangent.app.data.string
import dev.bangent.app.data.toolArguments
import dev.bangent.app.data.toolResultText
import dev.bangent.app.data.toolSummary
import dev.bangent.app.ui.components.DotLattice
import dev.bangent.app.ui.components.MarkdownText
import dev.bangent.app.ui.components.SelectableMarkdown
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

@Composable
fun MessageBubble(
    message: JsonObject,
    tools: Map<String, JsonObject>,
    loadResult: suspend (String) -> String?,
) {
    when (message.role()) {
        "user" -> UserBubble(message)
        "assistant" -> AssistantBubble(message, tools, loadResult)
        "toolResult" -> ToolResultRow(message)
        "bashExecution" -> BashCard(message)
        "branchSummary", "compactionSummary" -> SummaryCard(message)
        "custom" -> {
            if (message.string("display") != "false") {
                MarkdownText(toolResultText(message["content"]))
            }
        }

        else -> Unit
    }
}

@Composable
private fun UserBubble(message: JsonObject) {
    val text = message.contentBlocks().mapNotNull { block ->
        when (block.blockType()) {
            "text" -> block.blockText()
            "image" -> "[image]"
            else -> null
        }
    }.joinToString("\n").trim()
    if (text.isEmpty()) return
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
        Surface(
            color = MaterialTheme.colorScheme.primaryContainer,
            contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
            shape = MaterialTheme.shapes.large,
            modifier = Modifier.widthIn(max = 520.dp),
        ) {
            SelectableMarkdown(text, Modifier.padding(horizontal = 16.dp, vertical = 10.dp))
        }
    }
}

@Composable
private fun AssistantBubble(
    message: JsonObject,
    tools: Map<String, JsonObject>,
    loadResult: suspend (String) -> String?,
) {
    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        message.contentBlocks().forEachIndexed { index, block ->
            when (block.blockType()) {
                "text" -> {
                    val text = block.blockText()
                    if (text.isNotBlank()) MarkdownText(text)
                }

                "thinking" -> {
                    val text = block.blockText()
                    if (text.isNotBlank()) ThinkingCard(text, "thinking-$index")
                }

                "toolCall" -> {
                    val id = block.string("id").orEmpty()
                    val name = block.string("name").orEmpty()
                    ToolCard(
                        key = id.ifBlank { "tool-$index" },
                        callId = id,
                        name = name,
                        arguments = block["arguments"],
                        run = tools[id],
                        loadResult = loadResult,
                    )
                }
            }
        }
        val error = message.string("errorMessage")
        if (!error.isNullOrBlank()) {
            Text(
                error,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.error,
            )
        }
    }
}

@Composable
private fun ThinkingCard(text: String, key: String) {
    var open by rememberSaveable(key) { mutableStateOf(false) }
    Surface(
        color = MaterialTheme.colorScheme.surfaceContainer,
        shape = MaterialTheme.shapes.medium,
        onClick = { open = !open },
    ) {
        Column(Modifier.padding(horizontal = 14.dp, vertical = 10.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Icon(
                    Icons.Outlined.Psychology,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.tertiary,
                )
                Text(
                    stringResource(R.string.thinking),
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.weight(1f),
                )
                Icon(
                    if (open) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            AnimatedVisibility(open) {
                Text(
                    text,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(top = 8.dp),
                )
            }
        }
    }
}

@Composable
private fun ToolCard(
    key: String,
    callId: String,
    name: String,
    arguments: JsonElement?,
    run: JsonObject?,
    loadResult: suspend (String) -> String?,
) {
    var open by rememberSaveable(key) { mutableStateOf(false) }
    var fetched by remember(key) { mutableStateOf<String?>(null) }
    var loading by remember(key) { mutableStateOf(false) }
    val running = run?.bool("running") == true
    val failed = run?.bool("isError") == true
    val inline = toolResultText(run?.get("result")).ifBlank { toolResultText(run?.get("partialResult")) }
    val output = fetched ?: inline
    LaunchedEffect(open, callId) {
        if (open && output.isBlank() && !running && callId.isNotBlank() && !loading) {
            loading = true
            fetched = loadResult(callId)
            loading = false
        }
    }

    Surface(
        color = MaterialTheme.colorScheme.surfaceContainer,
        shape = MaterialTheme.shapes.medium,
        modifier = Modifier.fillMaxWidth().animateContentSize(),
        onClick = { open = !open },
    ) {
        Column(Modifier.padding(horizontal = 14.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (running) {
                    DotLattice(size = 16.dp, label = null)
                } else {
                    Icon(
                        when {
                            failed -> Icons.Outlined.ErrorOutline
                            else -> Icons.Outlined.Check
                        },
                        contentDescription = null,
                        tint = if (failed) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary,
                        modifier = Modifier.padding(1.dp),
                    )
                }
                Text(
                    name,
                    style = MaterialTheme.typography.labelLarge,
                    fontFamily = FontFamily.Monospace,
                )
                Text(
                    toolSummary(name, arguments),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                Icon(
                    if (open) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            AnimatedVisibility(open) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    val args = prettyJson(arguments)
                    if (args.isNotBlank() && args != "{}") {
                        LabeledCode(stringResource(R.string.tool_input), args)
                    }
                    when {
                        loading -> DotLattice(size = 16.dp, label = null)
                        output.isNotBlank() -> LabeledCode(stringResource(R.string.tool_output), output)
                        running -> Unit
                        else -> Text(
                            stringResource(R.string.tool_output),
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
            if (!open && output.isNotBlank()) {
                Text(
                    output.lineSequence().take(2).joinToString("\n"),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

@Composable
private fun LabeledCode(label: String, code: String) {
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(
            label,
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Surface(color = MaterialTheme.colorScheme.surfaceContainerHighest, shape = MaterialTheme.shapes.small) {
            Text(
                code,
                style = MaterialTheme.typography.bodySmall,
                fontFamily = FontFamily.Monospace,
                modifier = Modifier
                    .horizontalScroll(rememberScrollState())
                    .padding(horizontal = 10.dp, vertical = 8.dp),
            )
        }
    }
}

@Composable
private fun ToolResultRow(message: JsonObject) {
    var open by rememberSaveable(message.string("toolCallId")) { mutableStateOf(false) }
    val text = toolResultText(message).trim()
    if (text.isEmpty()) return
    val failed = message.bool("isError") == true
    Surface(
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        shape = MaterialTheme.shapes.medium,
        onClick = { open = !open },
    ) {
        Column(Modifier.padding(horizontal = 14.dp, vertical = 10.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Icon(
                    if (failed) Icons.Outlined.ErrorOutline else Icons.Outlined.Terminal,
                    contentDescription = null,
                    tint = if (failed) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Text(
                    message.string("toolName") ?: "tool",
                    style = MaterialTheme.typography.labelMedium,
                    fontFamily = FontFamily.Monospace,
                    modifier = Modifier.weight(1f),
                )
                Text(
                    stringResource(if (open) R.string.collapse else R.string.expand),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.primary,
                )
            }
            AnimatedVisibility(open) {
                Text(
                    text,
                    style = MaterialTheme.typography.bodySmall,
                    fontFamily = FontFamily.Monospace,
                    modifier = Modifier.padding(top = 6.dp),
                )
            }
        }
    }
}

@Composable
private fun BashCard(message: JsonObject) {
    var open by rememberSaveable(message["timestamp"]?.toString()) { mutableStateOf(false) }
    val command = message.string("command").orEmpty()
    val output = message.string("output").orEmpty()
    Surface(color = MaterialTheme.colorScheme.surfaceContainerHighest, shape = MaterialTheme.shapes.medium) {
        Column(Modifier.padding(horizontal = 14.dp, vertical = 10.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Icon(Icons.Outlined.Terminal, contentDescription = null)
                Text("bash", style = MaterialTheme.typography.labelMedium, fontFamily = FontFamily.Monospace)
            }
            Text(
                "$ $command",
                style = MaterialTheme.typography.bodySmall,
                fontFamily = FontFamily.Monospace,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(top = 6.dp),
                maxLines = if (open) Int.MAX_VALUE else 3,
                overflow = TextOverflow.Ellipsis,
            )
            if (output.isNotBlank()) {
                HorizontalDivider(Modifier.padding(vertical = 8.dp))
                Text(
                    output,
                    style = MaterialTheme.typography.bodySmall,
                    fontFamily = FontFamily.Monospace,
                    maxLines = if (open) Int.MAX_VALUE else 8,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (output.lines().size > 8 || command.length > 120) {
                Text(
                    stringResource(if (open) R.string.collapse else R.string.expand),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.padding(top = 6.dp),
                )
            }
        }
    }
}

@Composable
private fun SummaryCard(message: JsonObject) {
    Surface(color = MaterialTheme.colorScheme.secondaryContainer, shape = MaterialTheme.shapes.medium) {
        Text(
            message.string("summary").orEmpty(),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSecondaryContainer,
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
        )
    }
}
