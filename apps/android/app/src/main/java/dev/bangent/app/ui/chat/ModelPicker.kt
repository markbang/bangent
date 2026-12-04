package dev.bangent.app.ui.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.indication
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.bangent.app.R
import dev.bangent.app.data.ModelDto
import dev.bangent.app.ui.components.DotLattice
import dev.bangent.app.ui.components.SectionLabel
import dev.bangent.app.ui.components.pressScale
import dev.bangent.app.ui.theme.Bangent
import dev.bangent.app.ui.theme.Radius
import dev.bangent.app.ui.theme.TextStyles

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun ModelPickerSheet(
    state: ChatUiState,
    onSelectModel: (String, String) -> Unit,
    onSelectThinking: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Bangent.colors
    val haptic = LocalHapticFeedback.current
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        containerColor = colors.surface,
        tonalElevation = 0.dp,
        shape = Radius.sheetTop,
    ) {
        Column(
            Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(start = 16.dp, end = 16.dp, bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            SectionLabel(stringResource(R.string.model), Modifier.padding(horizontal = 4.dp))
            val choices = state.choices
            if (choices == null) {
                Box(Modifier.fillMaxWidth().height(96.dp), contentAlignment = Alignment.Center) {
                    DotLattice(size = 20.dp, color = colors.ink2, label = stringResource(R.string.working))
                }
                return@Column
            }
            val current = choices.models.firstOrNull { it.provider == state.provider && it.matches(state.model) }
            Column {
                choices.models.forEach { model ->
                    ModelRow(model, selected = model == current, onClick = { onSelectModel(model.provider, model.id) })
                }
            }

            val levels = (current ?: choices.models.firstOrNull())?.thinkingLevels.orEmpty()
            if (levels.size > 1) {
                SectionLabel(stringResource(R.string.thinking_level), Modifier.padding(start = 4.dp, top = 16.dp))
                val level = state.thinkingLevel ?: current?.thinkingLevel
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    levels.forEach { option ->
                        val chosen = option == level
                        val source = remember(option) { MutableInteractionSource() }
                        Box(
                            modifier = Modifier
                                .defaultMinSize(minWidth = 44.dp, minHeight = 44.dp)
                                .selectable(
                                    selected = chosen,
                                    interactionSource = source,
                                    indication = null,
                                    role = Role.RadioButton,
                                ) {
                                    if (!chosen) haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                    onSelectThinking(option)
                                }
                                .pressScale(source)
                                .clip(Radius.sm)
                                .background(if (chosen) colors.surface2 else colors.surface)
                                .border(1.dp, if (chosen) colors.fieldEdge else colors.hairline, Radius.sm)
                                .indication(source, ripple(color = colors.ink))
                                .padding(horizontal = 14.dp, vertical = 10.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(
                                option,
                                style = TextStyles.control,
                                color = if (chosen) colors.ink else colors.ink2,
                                maxLines = 1,
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun ModelRow(model: ModelDto, selected: Boolean, onClick: () -> Unit) {
    val colors = Bangent.colors
    val haptic = LocalHapticFeedback.current
    val source = remember(model.provider, model.id) { MutableInteractionSource() }
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 52.dp)
            .selectable(
                selected = selected,
                interactionSource = source,
                indication = null,
                role = Role.RadioButton,
                onClick = {
                    if (!selected) haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                    onClick()
                },
            )
            .pressScale(source)
            .clip(Radius.sm)
            .background(if (selected) colors.surface2 else colors.surface)
            .indication(source, ripple(color = colors.ink))
            .padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(Modifier.weight(1f)) {
            Text(model.name ?: model.id, style = TextStyles.body, color = colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(model.provider, style = TextStyles.caption, color = colors.ink2, maxLines = 1)
        }
        model.contextWindow?.let { Text("${it / 1000}k", style = TextStyles.mono, color = colors.ink2) }
        Box(Modifier.size(16.dp)) {
            if (selected) Icon(Icons.Outlined.Check, contentDescription = null, tint = colors.ink, modifier = Modifier.size(16.dp))
        }
    }
}

private fun ModelDto.matches(current: String?): Boolean =
    current != null && (current == id || current == name)
