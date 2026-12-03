package dev.bangent.app.ui.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material.icons.rounded.ArrowUpward
import androidx.compose.material.icons.rounded.Stop
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.bangent.app.R
import dev.bangent.app.ui.theme.Bangent
import dev.bangent.app.ui.theme.Radius
import dev.bangent.app.ui.theme.TextStyles

/**
 * One editing surface in one order: write, choose a model and thinking level, then stop or send.
 * While Pi works Stop stays beside Send, and a message sent then steers the run.
 */
@Composable
fun Composer(
    draft: String,
    running: Boolean,
    model: String?,
    thinkingLevel: String?,
    contextPercent: Int?,
    onDraftChange: (String) -> Unit,
    onSend: () -> Unit,
    onStop: () -> Unit,
    onModel: () -> Unit,
    onUsage: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Bangent.colors
    val placeholder = stringResource(R.string.chat_placeholder)
    Column(
        modifier
            .fillMaxWidth()
            .background(colors.surface, Radius.lg)
            .border(1.dp, colors.fieldEdge, Radius.lg)
            .padding(4.dp),
    ) {
        BasicTextField(
            value = draft,
            onValueChange = onDraftChange,
            textStyle = TextStyles.body.copy(color = colors.ink),
            cursorBrush = SolidColor(colors.ink),
            maxLines = 8,
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Default),
            modifier = Modifier.fillMaxWidth().semantics { contentDescription = placeholder },
            decorationBox = { inner ->
                Box(Modifier.fillMaxWidth().heightIn(min = 44.dp).padding(horizontal = 10.dp, vertical = 10.dp)) {
                    if (draft.isEmpty()) Text(placeholder, style = TextStyles.body, color = colors.ink2)
                    inner()
                }
            },
        )
        Row(verticalAlignment = Alignment.CenterVertically) {
            Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically) {
                Picker(model ?: stringResource(R.string.model), onModel, Modifier.widthIn(max = 168.dp))
                if (thinkingLevel != null) Picker(thinkingLevel, onModel)
            }
            if (contextPercent != null) {
                Text(
                    "$contextPercent%",
                    style = TextStyles.mono,
                    color = colors.ink2,
                    modifier = Modifier
                        .heightIn(min = 44.dp)
                        .clickable(role = Role.Button, onClickLabel = stringResource(R.string.show_usage), onClick = onUsage)
                        .padding(horizontal = 8.dp, vertical = 12.dp),
                )
            }
            if (running) {
                RoundAction(Icons.Rounded.Stop, stringResource(R.string.stop), onStop, fill = colors.surface, glyph = colors.ink, edge = colors.hairline)
            }
            val canSend = draft.isNotBlank()
            RoundAction(
                icon = Icons.Rounded.ArrowUpward,
                label = stringResource(R.string.send),
                onClick = onSend,
                enabled = canSend,
                fill = if (canSend) colors.ink else colors.surface2,
                glyph = if (canSend) colors.surface else colors.ink2,
            )
        }
    }
}

@Composable
private fun Picker(label: String, onClick: () -> Unit, modifier: Modifier = Modifier) {
    val colors = Bangent.colors
    Row(
        modifier
            .heightIn(min = 44.dp)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        Text(label, style = TextStyles.caption, color = colors.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
        Icon(Icons.Outlined.KeyboardArrowDown, null, tint = colors.ink2, modifier = Modifier.size(16.dp))
    }
}

/** A 36 dp round glyph inside a 44 dp touch target. */
@Composable
private fun RoundAction(
    icon: ImageVector,
    label: String,
    onClick: () -> Unit,
    fill: Color,
    glyph: Color,
    enabled: Boolean = true,
    edge: Color? = null,
) {
    Box(
        Modifier
            .size(44.dp)
            .clickable(enabled = enabled, role = Role.Button, onClickLabel = label, onClick = onClick)
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier
                .size(36.dp)
                .background(fill, CircleShape)
                .then(if (edge != null) Modifier.border(1.dp, edge, CircleShape) else Modifier),
            contentAlignment = Alignment.Center,
        ) {
            Icon(icon, contentDescription = null, tint = glyph, modifier = Modifier.size(18.dp))
        }
    }
}
