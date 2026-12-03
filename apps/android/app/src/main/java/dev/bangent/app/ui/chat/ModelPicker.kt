package dev.bangent.app.ui.chat

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import dev.bangent.app.R
import dev.bangent.app.data.ModelDto
import dev.bangent.app.ui.components.DotLattice

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun ModelPickerSheet(
    state: ChatUiState,
    onSelectModel: (String, String) -> Unit,
    onSelectThinking: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(
            Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(start = 24.dp, end = 24.dp, bottom = 32.dp),
        ) {
            Text(stringResource(R.string.model), style = MaterialTheme.typography.titleLarge)
            val choices = state.choices
            if (choices == null) {
                Box(Modifier.fillMaxWidth().height(96.dp), contentAlignment = Alignment.Center) {
                    DotLattice(size = 28.dp, label = null)
                }
                return@Column
            }

            Column(Modifier.padding(top = 12.dp)) {
                choices.models.forEach { model ->
                    ModelRow(
                        model = model,
                        selected = model.provider == state.provider && model.matches(state.model),
                        onClick = { onSelectModel(model.provider, model.id) },
                    )
                }
            }

            val selected = choices.models.firstOrNull {
                it.provider == state.provider && it.matches(state.model)
            } ?: choices.models.firstOrNull()
            val levels = selected?.thinkingLevels.orEmpty()
            if (levels.isNotEmpty()) {
                Text(
                    stringResource(R.string.thinking_level),
                    style = MaterialTheme.typography.titleMedium,
                    modifier = Modifier.padding(top = 24.dp, bottom = 8.dp),
                )
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    val current = state.thinkingLevel ?: selected?.thinkingLevel
                    levels.forEach { level ->
                        FilterChip(
                            selected = level == current,
                            onClick = { onSelectThinking(level) },
                            label = { Text(level) },
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun ModelRow(model: ModelDto, selected: Boolean, onClick: () -> Unit) {
    Row(
        Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RadioButton(selected = selected, onClick = null)
        Column(Modifier.weight(1f).padding(start = 8.dp)) {
            Text(model.name ?: model.id, style = MaterialTheme.typography.titleSmall)
            Text(
                model.provider,
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        model.contextWindow?.let {
            Text(
                "${it / 1000}k",
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

private fun ModelDto.matches(current: String?): Boolean =
    current != null && (current == id || current == name)
