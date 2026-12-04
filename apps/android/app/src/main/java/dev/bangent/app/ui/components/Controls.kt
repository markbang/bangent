package dev.bangent.app.ui.components

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.VisibilityThreshold
import androidx.compose.animation.core.animateFloatAsState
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
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MenuDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import dev.bangent.app.R
import dev.bangent.app.ui.theme.Bangent
import dev.bangent.app.ui.theme.Motion
import dev.bangent.app.ui.theme.Radius
import dev.bangent.app.ui.theme.TextStyles

private val ControlHeight = 44.dp
private val ControlPadding = PaddingValues(horizontal = 16.dp, vertical = 10.dp)

/** The page's one inverted, solid action. It gives slightly under the finger; its touch target does not move. */
@Composable
fun PrimaryButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    busy: Boolean = false,
) {
    val colors = Bangent.colors
    val haptic = LocalHapticFeedback.current
    val solid = enabled || busy
    val ink = if (solid) colors.surface else colors.ink2
    val source = remember { MutableInteractionSource() }
    Row(
        modifier
            .heightIn(min = ControlHeight)
            .minimumInteractiveComponentSize()
            .clickable(source, indication = null, enabled = enabled && !busy, role = Role.Button) {
                haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                onClick()
            }
            .pressScale(source)
            .clip(Radius.sm)
            .background(if (solid) colors.ink else colors.surface2)
            .indication(source, ripple(color = ink))
            .defaultMinSize(minWidth = ButtonDefaults.MinWidth, minHeight = ControlHeight)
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

/** An outlined action beside or below the primary one, with 44 dp touch floor and spring press. */
@Composable
fun SecondaryButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    busy: Boolean = false,
) {
    val colors = Bangent.colors
    val haptic = LocalHapticFeedback.current
    val ink = if (enabled && !busy) colors.ink else colors.ink2
    val source = remember { MutableInteractionSource() }
    Row(
        modifier
            .heightIn(min = ControlHeight)
            .minimumInteractiveComponentSize()
            .clickable(source, indication = null, enabled = enabled && !busy, role = Role.Button) {
                haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                onClick()
            }
            .pressScale(source)
            .clip(Radius.sm)
            .background(if (enabled || busy) colors.surface else colors.surface2)
            .border(1.dp, colors.hairline, Radius.sm)
            .indication(source, ripple(color = ink))
            .defaultMinSize(minWidth = ButtonDefaults.MinWidth, minHeight = ControlHeight)
            .padding(ControlPadding),
        horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (busy) {
            DotLattice(size = 14.dp, color = ink, label = null)
        }
        Text(text, style = TextStyles.control, color = ink)
    }
}

/** A borderless action that reads as text until pressed, with 44 dp touch floor and spring press. */
@Composable
fun QuietButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    danger: Boolean = false,
) {
    val colors = Bangent.colors
    val haptic = LocalHapticFeedback.current
    val activeInk = if (danger) colors.bad else colors.ink
    val ink = if (enabled) activeInk else colors.ink2
    val source = remember { MutableInteractionSource() }
    Row(
        modifier
            .heightIn(min = ControlHeight)
            .minimumInteractiveComponentSize()
            .clickable(source, indication = null, enabled = enabled, role = Role.Button) {
                haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                onClick()
            }
            .pressScale(source)
            .clip(Radius.sm)
            .indication(source, ripple(color = activeInk))
            .defaultMinSize(minWidth = ControlHeight, minHeight = ControlHeight)
            .padding(horizontal = 12.dp, vertical = 10.dp),
        horizontalArrangement = Arrangement.Center,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(text, style = TextStyles.control, color = ink)
    }
}

/** A glyph with a full 44 dp touch target, subtle spring press, and a name for screen readers. */
@Composable
fun IconAction(
    icon: ImageVector,
    label: String?,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    val colors = Bangent.colors
    val haptic = LocalHapticFeedback.current
    val source = remember { MutableInteractionSource() }
    Box(
        modifier
            .size(ControlHeight)
            .clickable(source, indication = null, enabled = enabled, role = Role.Button) {
                haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                onClick()
            }
            .pressScale(source)
            .clip(Radius.sm)
            .indication(source, ripple(color = colors.ink)),
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            icon,
            contentDescription = label,
            tint = if (enabled) colors.ink2 else colors.ink2.copy(alpha = 0.38f),
            modifier = Modifier.size(20.dp),
        )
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

/** A short, fixed choice drawn as one bordered strip with an M3E spring-sliding thumb. */
@Composable
fun <T> Segmented(
    options: List<T>,
    selected: T,
    onSelect: (T) -> Unit,
    label: @Composable (T) -> String,
    modifier: Modifier = Modifier,
) {
    if (options.isEmpty()) return
    val colors = Bangent.colors
    val haptic = LocalHapticFeedback.current
    val selectedIndex = options.indexOf(selected).coerceAtLeast(0)
    val thumbIndex by animateFloatAsState(
        targetValue = selectedIndex.toFloat(),
        animationSpec = Motion.spatial(),
        label = "segmented_thumb",
    )
    Row(
        modifier
            .heightIn(min = ControlHeight)
            .clip(Radius.sm)
            .background(colors.surface2, Radius.sm)
            .padding(2.dp)
            .drawBehind {
                val count = options.size
                val gapPx = 2.dp.toPx()
                val slotWidth = ((size.width - gapPx * (count - 1)) / count).coerceAtLeast(0f)
                val step = slotWidth + gapPx
                val left = if (layoutDirection == LayoutDirection.Rtl) {
                    size.width - slotWidth - thumbIndex * step
                } else {
                    thumbIndex * step
                }.coerceIn(0f, (size.width - slotWidth).coerceAtLeast(0f))
                val radiusPx = 4.dp.toPx()
                val strokePx = 1.dp.toPx()
                drawRoundRect(
                    color = colors.surface,
                    topLeft = Offset(left, 0f),
                    size = Size(slotWidth, size.height),
                    cornerRadius = CornerRadius(radiusPx, radiusPx),
                )
                drawRoundRect(
                    color = colors.hairline,
                    topLeft = Offset(left + strokePx / 2f, strokePx / 2f),
                    size = Size((slotWidth - strokePx).coerceAtLeast(0f), (size.height - strokePx).coerceAtLeast(0f)),
                    cornerRadius = CornerRadius(radiusPx, radiusPx),
                    style = Stroke(width = strokePx),
                )
            },
        horizontalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        options.forEach { option ->
            val chosen = option == selected
            val source = remember(option) { MutableInteractionSource() }
            val ink by animateColorAsState(
                targetValue = if (chosen) colors.ink else colors.ink2,
                animationSpec = Motion.fast(),
                label = "segmented_ink",
            )
            Box(
                Modifier
                    .weight(1f)
                    .heightIn(min = ControlHeight)
                    .selectable(
                        selected = chosen,
                        interactionSource = source,
                        indication = null,
                        role = Role.RadioButton,
                        onClick = {
                            if (!chosen) haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                            onSelect(option)
                        },
                    )
                    .pressScale(source)
                    .clip(Radius.sm)
                    .indication(source, ripple(color = colors.ink))
                    .padding(horizontal = 8.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    label(option),
                    style = TextStyles.control,
                    color = ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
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
