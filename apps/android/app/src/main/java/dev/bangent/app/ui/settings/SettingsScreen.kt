package dev.bangent.app.ui.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.bangent.app.AppContainer
import dev.bangent.app.BuildConfig
import dev.bangent.app.R
import dev.bangent.app.data.AppLanguage
import dev.bangent.app.data.AuthState
import dev.bangent.app.data.ModelDto
import dev.bangent.app.data.ThemeMode
import dev.bangent.app.data.primaryLocale
import dev.bangent.app.ui.auth.AccountsSheet
import dev.bangent.app.ui.chat.ModelRow
import dev.bangent.app.ui.components.DotLattice
import dev.bangent.app.ui.components.Field
import dev.bangent.app.ui.components.Hairline
import dev.bangent.app.ui.components.IconAction
import dev.bangent.app.ui.components.InlineError
import dev.bangent.app.ui.components.PrimaryButton
import dev.bangent.app.ui.components.QuietButton
import dev.bangent.app.ui.components.Reveal
import dev.bangent.app.ui.components.SecondaryButton
import dev.bangent.app.ui.components.SectionLabel
import dev.bangent.app.ui.components.Segmented
import dev.bangent.app.ui.theme.Bangent
import dev.bangent.app.ui.theme.Radius
import dev.bangent.app.ui.theme.TextStyles

@Composable
fun SettingsScreen(container: AppContainer, viewModel: SettingsViewModel, signedIn: AuthState.SignedIn, onBack: () -> Unit) {
    val theme by container.theme.collectAsStateWithLifecycle()
    val language by container.language.collectAsStateWithLifecycle()
    val state by viewModel.state.collectAsStateWithLifecycle()
    var choosingAccount by rememberSaveable { mutableStateOf(false) }
    SettingsContent(
        signedIn = signedIn,
        mode = theme.mode,
        language = language,
        state = state,
        onBack = onBack,
        onMode = container::setThemeMode,
        onLanguage = container::setLanguage,
        onModel = viewModel::saveModel,
        onAddExtension = viewModel::addExtension,
        onRemoveExtension = viewModel::removeExtension,
        onSignOut = container.session::signOut,
        onAccounts = { choosingAccount = true },
        onRunDiagnostics = viewModel::runDiagnostics,
    )
    if (choosingAccount) AccountsSheet(container, signedIn.baseUrl) { choosingAccount = false }
}

/** Active configuration first: who and where, appearance, language, then what Pi starts new chats with. No cards, no rules. */
@Composable
fun SettingsContent(
    signedIn: AuthState.SignedIn,
    mode: ThemeMode,
    state: SettingsUiState,
    onBack: () -> Unit,
    onMode: (ThemeMode) -> Unit,
    onModel: (ModelDto) -> Unit,
    onAddExtension: (String, () -> Unit) -> Unit,
    onRemoveExtension: (String) -> Unit,
    onSignOut: () -> Unit,
    onAccounts: () -> Unit,
    language: AppLanguage = AppLanguage.System,
    onLanguage: (AppLanguage) -> Unit = {},
    onRunDiagnostics: () -> Unit = {},
) {
    val colors = Bangent.colors
    var choosing by rememberSaveable { mutableStateOf(false) }
    Column(
        Modifier
            .fillMaxSize()
            .background(colors.paper)
            .statusBarsPadding()
            .navigationBarsPadding(),
    ) {
        Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(start = 4.dp, end = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            IconAction(Icons.AutoMirrored.Outlined.ArrowBack, stringResource(R.string.back), onBack)
            Text(stringResource(R.string.settings), style = TextStyles.heading, color = colors.ink, modifier = Modifier.weight(1f).padding(horizontal = 4.dp))
            QuietButton(stringResource(R.string.sign_out), onClick = onSignOut)
        }
        Column(
            Modifier
                .verticalScroll(rememberScrollState())
                .padding(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(32.dp),
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                SectionLabel(stringResource(R.string.account))
                Row(
                    Modifier.fillMaxWidth().heightIn(min = 56.dp)
                        .clickable(role = Role.Button, onClickLabel = stringResource(R.string.accounts), onClick = onAccounts),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(Modifier.weight(1f)) {
                        Text(signedIn.email, style = TextStyles.body, color = colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(signedIn.baseUrl, style = TextStyles.mono, color = colors.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    Icon(Icons.Outlined.KeyboardArrowDown, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(20.dp))
                }
            }
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SectionLabel(stringResource(R.string.appearance))
                Segmented(
                    options = ThemeMode.entries,
                    selected = mode,
                    onSelect = onMode,
                    label = {
                        stringResource(
                            when (it) {
                                ThemeMode.System -> R.string.theme_system
                                ThemeMode.Light -> R.string.theme_light
                                ThemeMode.Dark -> R.string.theme_dark
                            },
                        )
                    },
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SectionLabel(stringResource(R.string.language))
                Segmented(
                    options = AppLanguage.entries,
                    selected = language,
                    onSelect = onLanguage,
                    label = {
                        stringResource(
                            when (it) {
                                AppLanguage.System -> R.string.language_system
                                AppLanguage.English -> R.string.language_english
                                AppLanguage.Chinese -> R.string.language_chinese
                            },
                        )
                    },
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            DefaultModel(state, onChoose = { choosing = true })
            ConnectivityDiagnostics(state, onRun = onRunDiagnostics)
            Extensions(state, onAddExtension, onRemoveExtension)
            Text(stringResource(R.string.version, BuildConfig.VERSION_NAME), style = TextStyles.caption, color = colors.ink2)
        }
    }
    if (choosing) {
        DefaultModelSheet(
            models = state.settings?.models.orEmpty(),
            current = state.settings?.model,
            onChoose = {
                choosing = false
                onModel(it)
            },
            onDismiss = { choosing = false },
        )
    }
}

@Composable
private fun DefaultModel(state: SettingsUiState, onChoose: () -> Unit) {
    val colors = Bangent.colors
    val settings = state.settings
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        SectionLabel(stringResource(R.string.default_model))
        when {
            settings != null -> {
                val current = settings.models.firstOrNull { "${it.provider}/${it.id}" == settings.model }
                Row(
                    Modifier
                        .fillMaxWidth()
                        .heightIn(min = 44.dp)
                        .background(colors.surface, Radius.sm)
                        .border(1.dp, colors.fieldEdge, Radius.sm)
                        .clickable(enabled = settings.models.isNotEmpty() && !state.modelBusy, role = Role.Button, onClick = onChoose)
                        .padding(horizontal = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        current?.let { it.name ?: it.id } ?: settings.model ?: stringResource(R.string.no_models),
                        style = TextStyles.body,
                        color = if (current != null || settings.model != null) colors.ink else colors.ink2,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    if (state.modelBusy) DotLattice(size = 16.dp, color = colors.ink2, label = null)
                    else Icon(Icons.Outlined.KeyboardArrowDown, null, tint = colors.ink2, modifier = Modifier.size(16.dp))
                }
            }
            state.loadError == null -> DotLattice(size = 20.dp, color = colors.ink2, label = stringResource(R.string.loading))
        }
        Text(stringResource(R.string.default_model_hint), style = TextStyles.caption, color = colors.ink2)
        (state.loadError ?: state.modelError ?: settings?.error?.takeIf { it.isNotBlank() })?.let { InlineError(it) }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun DefaultModelSheet(models: List<ModelDto>, current: String?, onChoose: (ModelDto) -> Unit, onDismiss: () -> Unit) {
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        containerColor = Bangent.colors.surface,
        tonalElevation = 0.dp,
        shape = Radius.sheetTop,
    ) {
        Column(
            Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(start = 16.dp, end = 16.dp, bottom = 24.dp),
        ) {
            SectionLabel(stringResource(R.string.default_model), Modifier.padding(start = 4.dp, bottom = 8.dp))
            models.forEach { model -> ModelRow(model, selected = "${model.provider}/${model.id}" == current, onClick = { onChoose(model) }) }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ConnectivityDiagnostics(
    state: SettingsUiState,
    onRun: () -> Unit,
) {
    val colors = Bangent.colors
    val locale = LocalConfiguration.current.primaryLocale()
    val report = state.diagnostics
    val buttonLabel = when {
        state.diagnosticsBusy -> stringResource(R.string.diagnostics_running)
        report != null -> stringResource(R.string.diagnostics_rerun)
        else -> stringResource(R.string.diagnostics_run)
    }
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        SectionLabel(stringResource(R.string.diagnostics_title))
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            SecondaryButton(
                text = buttonLabel,
                onClick = onRun,
                enabled = !state.diagnosticsBusy,
                busy = state.diagnosticsBusy,
                modifier = Modifier.testTag(DIAGNOSTICS_RUN_TAG),
            )
            if (report != null) {
                val checkedTime = formatDiagnosticsTime(report.checkedAt, locale)
                if (checkedTime.isNotEmpty()) {
                    Text(
                        stringResource(R.string.diagnostics_checked_at, checkedTime),
                        style = TextStyles.mono,
                        color = colors.ink2,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier
                            .align(Alignment.CenterVertically)
                            .testTag(DIAGNOSTICS_CHECKED_AT_TAG),
                    )
                }
            }
        }
        Reveal(open = state.diagnosticsError != null) {
            state.diagnosticsError?.let { error ->
                InlineError(
                    stringResource(error.messageRes),
                    modifier = Modifier.testTag(DIAGNOSTICS_ERROR_TAG),
                )
            }
        }
        Reveal(open = report != null) {
            if (report != null) {
                val rows = buildDiagnosticsRows(report)
                Column(Modifier.fillMaxWidth().testTag(DIAGNOSTICS_LIST_TAG)) {
                    Hairline()
                    rows.forEachIndexed { index, row ->
                        DiagnosticsRowItem(row)
                        if (index < rows.lastIndex) Hairline()
                    }
                    Hairline()
                }
            }
        }
    }
}

@Composable
private fun DiagnosticsRowItem(row: DiagnosticsRowSpec) {
    val colors = Bangent.colors
    val toneColor = when (row.tone) {
        DiagnosticsTone.Ok -> colors.ok
        DiagnosticsTone.Warn -> colors.ember
        DiagnosticsTone.Bad -> colors.bad
        DiagnosticsTone.Muted -> colors.ink2
    }
    val detailParts = buildList {
        row.modelRef?.let { add(it) }
        row.modeRes?.let { add(stringResource(it)) }
        row.reasonRes?.let { add(stringResource(it)) }
        row.latencyMs?.let { add(stringResource(R.string.diagnostics_latency, it)) }
    }
    Column(
        Modifier
            .fillMaxWidth()
            .testTag("diagnostics_row_${row.id.tag}")
            .padding(vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        Row(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                stringResource(row.labelRes),
                style = TextStyles.body,
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            Row(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(Modifier.size(6.dp).clip(CircleShape).background(toneColor))
                Text(
                    stringResource(row.statusRes),
                    style = TextStyles.control,
                    color = toneColor,
                    maxLines = 1,
                )
            }
        }
        if (detailParts.isNotEmpty()) {
            Text(
                detailParts.joinToString(" · "),
                style = TextStyles.mono,
                color = colors.ink2,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

internal const val DIAGNOSTICS_RUN_TAG = "settings_diagnostics_run"
internal const val DIAGNOSTICS_CHECKED_AT_TAG = "settings_diagnostics_checked_at"
internal const val DIAGNOSTICS_ERROR_TAG = "settings_diagnostics_error"
internal const val DIAGNOSTICS_LIST_TAG = "settings_diagnostics_list"

@Composable
private fun Extensions(state: SettingsUiState, onAdd: (String, () -> Unit) -> Unit, onRemove: (String) -> Unit) {
    val colors = Bangent.colors
    var name by rememberSaveable { mutableStateOf("") }
    val busy = state.extensionWork != null
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        SectionLabel(stringResource(R.string.extensions))
        Text(stringResource(R.string.extensions_hint), style = TextStyles.caption, color = colors.ink2)
        Field(value = name, onValueChange = { name = it }, label = stringResource(R.string.extension_package), placeholder = "@scope/pi-extension", enabled = !busy)
        PrimaryButton(
            stringResource(R.string.add_extension),
            enabled = state.settings != null && name.isNotBlank(),
            busy = state.extensionWork == ExtensionWork.Installing,
            onClick = { onAdd(name) { name = "" } },
        )
        state.extensionWork?.let { work ->
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                DotLattice(size = 14.dp, color = colors.ink2, label = null)
                Text(
                    stringResource(if (work == ExtensionWork.Installing) R.string.installing else R.string.removing),
                    style = TextStyles.caption,
                    color = colors.ink2,
                )
            }
        }
        state.extensionError?.let { InlineError(it) }
        state.extensions.forEach { extension ->
            Row(Modifier.fillMaxWidth().heightIn(min = 44.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(extension.name, style = TextStyles.body, color = colors.ink, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    Text(extension.version, style = TextStyles.mono, color = colors.ink2)
                }
                QuietButton(stringResource(R.string.remove), enabled = !busy, onClick = { onRemove(extension.name) })
            }
        }
    }
}
