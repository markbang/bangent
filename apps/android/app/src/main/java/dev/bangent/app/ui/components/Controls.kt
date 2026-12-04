package dev.bangent.app.ui.components

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.VisibilityThreshold
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.indication
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.material3.ripple
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MenuDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import dev.bangent.app.R
import dev.bangent.app.ui.theme.Bangent
import dev.bangent.app.ui.theme.Motion
import dev.bangent.app.ui.theme.Radius
import dev.bangent.app.ui.theme.TextStyles

private val ControlHeight = 44.dp
private val ControlPadding = PaddingValues(horizontal = 16.dp, vertical = 10.dp)

/** The page's one inverted, solid action. It gives slightly under the finger; its 48 dp touch target does not move. */
@Composable
fun PrimaryButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    busy: Boolean = false,
) {
    val colors = Bangent.colors
    val solid = enabled || busy
    val ink = if (solid) colors.surface else colors.ink2
    val source = remember { MutableInteractionSource() }
    Row(
        modifier
            .heightIn(min = ControlHeight)
            .minimumInteractiveComponentSize()
            .clickable(source, indication = null, enabled = enabled && !busy, role = Role.Button, onClick = onClick)
            .pressScale(source)
            .clip(Radius.sm)
            .background(if (solid) colors.ink else colors.surface2)
            .indication(source, ripple(color = ink))
            .defaultMinSize(minWidth = ButtonDefaults.MinWidth, minHeight = ButtonDefaults.MinHeight)
            .padding(ControlPadding),
        horizontalArrangement = Arrangement.Center,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (busy) {
            DotLattice(size = 16.dp, color = ink, label = stringResource(R.string.working))
        } else {
            Text(text, style = TextStyles.control, color = ink)
        }
    }
}

/** An outlined action beside or below the primary one. */
@Composable
fun SecondaryButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    val colors = Bangent.colors
    OutlinedButton(
        onClick = onClick,
        enabled = enabled,
        modifier = modifier.heightIn(min = ControlHeight),
        shape = Radius.sm,
        contentPadding = ControlPadding,
        border = BorderStroke(1.dp, colors.hairline),
        colors = ButtonDefaults.outlinedButtonColors(containerColor = colors.surface, contentColor = colors.ink),
    ) {
        Text(text, style = TextStyles.control)
    }
}

/** A borderless action that reads as text until pressed. */
@Composable
fun QuietButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    danger: Boolean = false,
) {
    val colors = Bangent.colors
    TextButton(
        onClick = onClick,
        enabled = enabled,
        modifier = modifier.heightIn(min = ControlHeight),
        shape = Radius.sm,
        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 10.dp),
        colors = ButtonDefaults.textButtonColors(contentColor = if (danger) colors.bad else colors.ink),
    ) {
        Text(text, style = TextStyles.control)
    }
}

/** A glyph with a full touch target and a name for screen readers. */
@Composable
fun IconAction(
    icon: ImageVector,
    label: String?,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    IconButton(
        onClick = onClick,
        enabled = enabled,
        modifier = modifier.size(ControlHeight),
        colors = IconButtonDefaults.iconButtonColors(contentColor = Bangent.colors.ink2),
    ) {
        Icon(icon, contentDescription = label, modifier = Modifier.size(20.dp))
    }
}

/** A labelled single field: the label stays visible above the input, errors read below it. */
@Composable
fun Field(
    value: String,
    onValueChange: (String) -> Unit,
    label: String?,
    modifier: Modifier = Modifier,
    placeholder: String? = null,
    hint: String? = null,
    error: Boolean = false,
    singleLine: Boolean = true,
    minLines: Int = 1,
    enabled: Boolean = true,
    keyboardOptions: KeyboardOptions = KeyboardOptions.Default,
    keyboardActions: KeyboardActions = KeyboardActions.Default,
    visualTransformation: VisualTransformation = VisualTransformation.None,
    leading: (@Composable () -> Unit)? = null,
    trailing: (@Composable RowScope.() -> Unit)? = null,
) {
    val colors = Bangent.colors
    val interaction = remember { MutableInteractionSource() }
    val focused by interaction.collectIsFocusedAsState()
    val edge = when {
        error -> colors.bad
        focused -> colors.ink
        else -> colors.fieldEdge
    }
    Column(modifier, verticalArrangement = Arrangement.spacedBy(6.dp)) {
        if (label != null) Text(label, style = TextStyles.caption, color = colors.ink2)
        BasicTextField(
            value = value,
            onValueChange = onValueChange,
            enabled = enabled,
            singleLine = singleLine,
            minLines = minLines,
            maxLines = if (singleLine) 1 else 8,
            textStyle = TextStyles.body.copy(color = colors.ink),
            cursorBrush = SolidColor(colors.ink),
            keyboardOptions = keyboardOptions,
            keyboardActions = keyboardActions,
            visualTransformation = visualTransformation,
            interactionSource = interaction,
            modifier = Modifier.fillMaxWidth(),
            decorationBox = { inner ->
                Row(
                    Modifier
                        .fillMaxWidth()
                        .heightIn(min = ControlHeight)
                        .background(colors.surface, Radius.sm)
                        .border(if (focused) 2.dp else 1.dp, edge, Radius.sm)
                        .padding(start = if (leading == null) 12.dp else 4.dp, end = if (trailing == null) 12.dp else 0.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (leading != null) Box(Modifier.padding(start = 8.dp, end = 8.dp)) { leading() }
                    Box(Modifier.weight(1f).padding(vertical = 10.dp)) {
                        if (value.isEmpty() && placeholder != null) {
                            Text(placeholder, style = TextStyles.body, color = colors.ink2)
                        }
                        inner()
                    }
                    trailing?.invoke(this)
                }
            },
        )
        if (hint != null) Text(hint, style = TextStyles.caption, color = if (error) colors.bad else colors.ink2)
    }
}

/** A short, fixed choice drawn as one bordered strip. */
@Composable
fun <T> Segmented(
    options: List<T>,
    selected: T,
    onSelect: (T) -> Unit,
    label: @Composable (T) -> String,
    modifier: Modifier = Modifier,
) {
    val colors = Bangent.colors
    Row(
        modifier
            .background(colors.surface2, Radius.sm)
            .padding(2.dp),
        horizontalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        options.forEach { option ->
            val chosen = option == selected
            Box(
                Modifier
                    .weight(1f)
                    .heightIn(min = 40.dp)
                    .background(if (chosen) colors.surface else colors.surface2, Radius.sm)
                    .then(if (chosen) Modifier.border(1.dp, colors.hairline, Radius.sm) else Modifier)
                    .selectable(selected = chosen, role = Role.RadioButton, onClick = { onSelect(option) }),
                contentAlignment = Alignment.Center,
            ) {
                Text(label(option), style = TextStyles.control, color = if (chosen) colors.ink else colors.ink2)
            }
        }
    }
}

@Composable
fun Hairline(modifier: Modifier = Modifier) {
    HorizontalDivider(modifier, thickness = 1.dp, color = Bangent.colors.hairline)
}

/** An error said in words, in the error ink, where it happened. */
@Composable
fun InlineError(text: String, modifier: Modifier = Modifier) {
    Text(text, style = TextStyles.caption, color = Bangent.colors.bad, modifier = modifier)
}

/** A quiet section label: small, secondary ink, sentence case. */
@Composable
fun SectionLabel(text: String, modifier: Modifier = Modifier) {
    Text(text, style = TextStyles.caption, color = Bangent.colors.ink2, modifier = modifier)
}

/** A floating menu: the surface colour, one hairline, no shadow. */
@Composable
fun Menu(expanded: Boolean, onDismiss: () -> Unit, content: @Composable () -> Unit) {
    val colors = Bangent.colors
    DropdownMenu(
        expanded = expanded,
        onDismissRequest = onDismiss,
        shape = Radius.lg,
        containerColor = colors.surface,
        tonalElevation = 0.dp,
        shadowElevation = 0.dp,
        border = BorderStroke(1.dp, colors.hairline),
    ) { content() }
}

@Composable
fun MenuItem(text: String, onClick: () -> Unit, danger: Boolean = false) {
    val colors = Bangent.colors
    DropdownMenuItem(
        text = { Text(text, style = TextStyles.control) },
        onClick = onClick,
        colors = MenuDefaults.itemColors(textColor = if (danger) colors.bad else colors.ink),
        modifier = Modifier.heightIn(min = ControlHeight),
    )
}

/** Smooth M3E height-and-fade reveal without vertical overshoot. */
@Composable
fun Reveal(open: Boolean, content: @Composable () -> Unit) {
    AnimatedVisibility(
        visible = open,
        enter = expandVertically(Motion.size(IntSize.VisibilityThreshold)) + fadeIn(Motion.base()),
        exit = shrinkVertically(Motion.size(IntSize.VisibilityThreshold)) + fadeOut(Motion.fast()),
    ) { content() }
}

/** Single-line restrained reconnect strip under the top bar; collapses silently once healthy. */
@Composable
fun ReconnectingBanner(visible: Boolean, modifier: Modifier = Modifier) {
    val colors = Bangent.colors
    Reveal(open = visible) {
        Column(modifier.fillMaxWidth().background(colors.surface2)) {
            Row(
                Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                DotLattice(size = 14.dp, color = colors.ink2, label = null)
                Text(
                    stringResource(R.string.reconnecting),
                    style = TextStyles.caption,
                    color = colors.ink2,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Hairline()
        }
    }
}
