package dev.bangent.app.ui.usage

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectDragGesturesAfterLongPress
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dev.bangent.app.R
import dev.bangent.app.data.ApiClient
import dev.bangent.app.data.UsageCalendar
import dev.bangent.app.data.UsageReportDto
import dev.bangent.app.data.UsageTotalsDto
import dev.bangent.app.data.formatTokens
import dev.bangent.app.data.primaryLocale
import dev.bangent.app.ui.chat.ChatUiState
import dev.bangent.app.ui.components.DotLattice
import dev.bangent.app.ui.components.IconAction
import dev.bangent.app.ui.components.InlineError
import dev.bangent.app.ui.components.QuietButton
import dev.bangent.app.ui.components.SectionLabel
import dev.bangent.app.ui.theme.Bangent
import dev.bangent.app.ui.theme.Radius
import dev.bangent.app.ui.theme.TextStyles
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import java.text.NumberFormat
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

data class UsageUiState(val report: UsageReportDto? = null, val root: String? = null, val error: String? = null)

/** Every model call of the account over the last 53 weeks, in the phone's time zone. */
class UsageViewModel(client: ApiClient) : ViewModel() {
    private val _state = MutableStateFlow(UsageUiState())
    val state: StateFlow<UsageUiState> = _state.asStateFlow()

    init {
        viewModelScope.launch {
            _state.value = try {
                coroutineScope {
                    val report = async { client.usage(ZoneId.systemDefault().id) }
                    val projects = async { client.projects() }
                    UsageUiState(report = report.await(), root = projects.await().root)
                }
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                UsageUiState(error = failure.message ?: failure.javaClass.simpleName)
            }
        }
    }

    class Factory(private val api: ApiClient) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T = UsageViewModel(api) as T
    }
}

@Composable
fun UsageScreen(viewModel: UsageViewModel, onBack: () -> Unit) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    UsageContent(state, onBack)
}

@Composable
fun UsageContent(state: UsageUiState, onBack: () -> Unit) {
    val colors = Bangent.colors
    val report = state.report
    Column(Modifier.fillMaxSize().background(colors.paper).statusBarsPadding().navigationBarsPadding()) {
        Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            IconAction(Icons.AutoMirrored.Outlined.ArrowBack, stringResource(R.string.back), onBack)
            Text(stringResource(R.string.usage), style = TextStyles.heading, color = colors.ink, modifier = Modifier.padding(horizontal = 4.dp))
        }
        Column(
            Modifier.verticalScroll(rememberScrollState()).padding(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(32.dp),
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                Text(stringResource(R.string.usage_last_year), style = TextStyles.heading, color = colors.ink)
                when {
                    report != null -> Figures(report.total)
                    state.error == null -> DotLattice(size = 20.dp, color = colors.ink2, label = stringResource(R.string.loading))
                }
                if (report != null) Heatmap(report)
                state.error?.let { InlineError(it) }
                if (report != null && report.total.calls == 0L) Text(stringResource(R.string.usage_empty), style = TextStyles.body, color = colors.ink2)
            }
            if (report != null && report.models.isNotEmpty()) {
                Table(
                    title = stringResource(R.string.usage_by_model),
                    column = stringResource(R.string.usage_model),
                    rows = report.models.map { Triple(it.model, it.provider, UsageTotalsDto(it.tokens, it.cost, it.calls)) },
                )
            }
            if (report != null && report.projects.isNotEmpty()) {
                Table(
                    title = stringResource(R.string.usage_by_project),
                    column = stringResource(R.string.usage_project),
                    rows = report.projects.map { Triple(projectName(it.project, state.root), null, UsageTotalsDto(it.tokens, it.cost, it.calls)) },
                )
            }
        }
    }
}

/** The project a session ran in, as the list names it: the root by its folder name, any other by its id. */
private fun projectName(project: String, root: String?): String =
    if (project == ".") root?.split('/')?.lastOrNull { it.isNotEmpty() } ?: project else project

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Figures(total: UsageTotalsDto) {
    val colors = Bangent.colors
    val locale = LocalConfiguration.current.primaryLocale()
    val integerFormat = remember(locale) { NumberFormat.getIntegerInstance(locale) }
    val hit = UsageCalendar.cacheHitRate(total.tokens)
    val figures = listOf(
        stringResource(R.string.usage_tokens) to formatTokens(total.tokens.total),
        stringResource(R.string.usage_cost) to UsageCalendar.costText(total.cost),
        stringResource(R.string.usage_calls) to integerFormat.format(total.calls),
        stringResource(R.string.usage_cache_hit) to (hit?.let { "$it%" } ?: "—"),
    )
    FlowRow(horizontalArrangement = Arrangement.spacedBy(24.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        figures.forEach { (label, value) ->
            Column(Modifier.width(128.dp)) {
                Text(value, style = TextStyles.title.copy(fontFamily = TextStyles.mono.fontFamily), color = colors.ink, maxLines = 1)
                Text(label, style = TextStyles.caption, color = colors.ink2)
            }
        }
    }
}

private val Cell = 14.dp
private val Gap = 3.dp
internal const val HEATMAP_GRID_TAG = "usage_heatmap_grid"
internal const val HEATMAP_READOUT_TAG = "usage_heatmap_readout"

/**
 * 53 Sunday-first weeks, one column each, scrolled to the newest. Tapping or press-and-drag scrubbing
 * reads the day out on the line below with subtle per-cell haptics; weekday labels stay put while the
 * weeks scroll.
 */
@Composable
private fun Heatmap(report: UsageReportDto) {
    val colors = Bangent.colors
    val locale = LocalConfiguration.current.primaryLocale()
    val density = LocalDensity.current
    val layoutDirection = LocalLayoutDirection.current
    val haptic = LocalHapticFeedback.current
    val weeks = remember(report) { UsageCalendar.safeWeeksOf(report.from, report.to) }
    val levels = remember(report) { UsageCalendar.levelsOf(report.days) }
    val byDate = remember(report) { report.days.associateBy { it.date } }
    val initialSelected = remember(report, weeks) { UsageCalendar.initialSelectedDate(report, weeks) }
    val selectedState = remember(report, initialSelected) { mutableStateOf(initialSelected) }
    val selected = selectedState.value
    var scrubbing by remember(report) { mutableStateOf(false) }
    val scroll = rememberScrollState()
    LaunchedEffect(scroll.maxValue) { scroll.scrollTo(scroll.maxValue) }
    val steps = listOf(colors.surface2) + colors.heat
    val dayFormat = remember(locale) { DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).withLocale(locale) }
    val integerFormat = remember(locale) { NumberFormat.getIntegerInstance(locale) }
    val shape = Radius.xs
    val cellPx = with(density) { Cell.toPx() }
    val gapPx = with(density) { Gap.toPx() }

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (weeks.isNotEmpty()) {
            Row {
                Column(Modifier.padding(end = 4.dp), verticalArrangement = Arrangement.spacedBy(Gap)) {
                    val names = remember { java.time.DayOfWeek.entries }
                    for (index in 0 until 7) {
                        val day = names[(index + 6) % 7]
                        Box(Modifier.height(Cell), contentAlignment = Alignment.CenterStart) {
                            if (index % 2 == 1) {
                                Text(day.getDisplayName(java.time.format.TextStyle.SHORT, locale), style = TextStyles.caption, color = colors.ink2, maxLines = 1)
                            }
                        }
                    }
                }
                Box(Modifier.horizontalScroll(scroll).testTag(HEATMAP_GRID_TAG)) {
                    Row(
                        modifier = Modifier
                            .pointerInput(weeks, cellPx, gapPx, layoutDirection, selectedState) {
                                fun pick(x: Float, y: Float, forceHaptic: Boolean) {
                                    val effectiveX = if (layoutDirection == LayoutDirection.Rtl) size.width - x else x
                                    val target = UsageCalendar.dateAtOffset(weeks, effectiveX, y, cellPx, gapPx) ?: return
                                    if (target != selectedState.value) {
                                        selectedState.value = target
                                        haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                    } else if (forceHaptic) {
                                        haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                    }
                                }
                                detectDragGesturesAfterLongPress(
                                    onDragStart = { offset ->
                                        scrubbing = true
                                        pick(offset.x, offset.y, forceHaptic = true)
                                    },
                                    onDragEnd = { scrubbing = false },
                                    onDragCancel = { scrubbing = false },
                                    onDrag = { change, _ ->
                                        change.consume()
                                        pick(change.position.x, change.position.y, forceHaptic = false)
                                    },
                                )
                            },
                        horizontalArrangement = Arrangement.spacedBy(Gap),
                    ) {
                        weeks.forEach { week ->
                            Column(verticalArrangement = Arrangement.spacedBy(Gap)) {
                                week.forEach { date ->
                                    if (date == null) {
                                        Spacer(Modifier.size(Cell))
                                    } else {
                                        val chosen = date == selected
                                        val borderWidth = if (scrubbing) 1.5.dp else 1.dp
                                        Box(
                                            Modifier
                                                .size(Cell)
                                                .background(steps[levels[date] ?: 0], shape)
                                                .then(if (chosen) Modifier.border(borderWidth, colors.ink, shape) else Modifier)
                                                .selectable(selected = chosen, role = Role.RadioButton) {
                                                    if (selectedState.value != date) {
                                                        selectedState.value = date
                                                        haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                                    }
                                                },
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        if (selected.isNotBlank() || weeks.isNotEmpty()) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                val day = byDate[selected]
                val label = UsageCalendar.formatDate(selected, dayFormat)
                Text(
                    if (day == null) {
                        stringResource(R.string.usage_no_day, label)
                    } else {
                        stringResource(
                            R.string.usage_day,
                            label,
                            formatTokens(day.tokens.total),
                            UsageCalendar.costText(day.cost),
                            integerFormat.format(day.calls),
                        )
                    },
                    style = TextStyles.mono,
                    color = colors.ink2,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f).testTag(HEATMAP_READOUT_TAG),
                )
            }
        }
        if (weeks.isNotEmpty()) {
            Row(horizontalArrangement = Arrangement.spacedBy(Gap), verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(R.string.usage_less), style = TextStyles.caption, color = colors.ink2, modifier = Modifier.padding(end = 4.dp))
                steps.forEach { Box(Modifier.size(Cell).background(it, shape)) }
                Text(stringResource(R.string.usage_more), style = TextStyles.caption, color = colors.ink2, modifier = Modifier.padding(start = 4.dp))
            }
        }
    }
}

/** Complete session usage diagnostics dialog invoked from the chat screen. */
@Composable
internal fun SessionUsageDialog(state: ChatUiState, onDismiss: () -> Unit) {
    val colors = Bangent.colors
    val locale = LocalConfiguration.current.primaryLocale()
    val integerFormat = remember(locale) { NumberFormat.getIntegerInstance(locale) }
    val diagnostics = remember(state.stats, state.view) {
        UsageCalendar.sessionDiagnostics(state.stats, state.view)
    }
    AlertDialog(
        onDismissRequest = onDismiss,
        shape = Radius.lg,
        containerColor = colors.surface,
        tonalElevation = 0.dp,
        title = { Text(stringResource(R.string.usage_title), style = TextStyles.heading, color = colors.ink) },
        text = {
            Column(Modifier.widthIn(min = 240.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                if (!diagnostics.hasAnyData) {
                    Text(stringResource(R.string.usage_unavailable), style = TextStyles.body, color = colors.ink2)
                } else {
                    diagnostics.contextWindow?.let { window ->
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            val percent = diagnostics.contextPercent ?: 0.0
                            LinearProgressIndicator(
                                progress = { (percent / 100.0).toFloat().coerceIn(0f, 1f) },
                                modifier = Modifier.fillMaxWidth(),
                                color = colors.ink,
                                trackColor = colors.surface2,
                                drawStopIndicator = {},
                            )
                            Row(
                                Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                val summary = diagnostics.contextTokens?.let { used ->
                                    stringResource(
                                        R.string.context_used,
                                        integerFormat.format(used),
                                        integerFormat.format(window),
                                    )
                                } ?: stringResource(R.string.context_waiting, integerFormat.format(window))
                                Text(
                                    summary,
                                    style = TextStyles.mono,
                                    color = colors.ink,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f),
                                )
                                diagnostics.contextPercent?.let { pct ->
                                    Text(
                                        "${Math.round(pct)}%",
                                        style = TextStyles.mono,
                                        color = colors.ink2,
                                        modifier = Modifier.padding(start = 8.dp),
                                    )
                                }
                            }
                        }
                    }
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        UsageMetricRow(
                            label = stringResource(R.string.usage_speed),
                            value = diagnostics.speedTokPerSec?.let {
                                stringResource(R.string.usage_speed_value, Math.round(it))
                            } ?: "—",
                        )
                        UsageMetricRow(
                            label = stringResource(R.string.usage_cache_hit),
                            value = diagnostics.cacheHitPercent?.let { "$it%" } ?: "—",
                        )
                        diagnostics.tokens?.let { tokens ->
                            UsageMetricRow(
                                label = stringResource(R.string.usage_cache_read),
                                value = formatTokens(tokens.cacheRead),
                            )
                            UsageMetricRow(
                                label = stringResource(R.string.usage_cache_write),
                                value = formatTokens(tokens.cacheWrite),
                            )
                            UsageMetricRow(
                                label = stringResource(R.string.usage_input),
                                value = formatTokens(tokens.input),
                            )
                            UsageMetricRow(
                                label = stringResource(R.string.usage_output),
                                value = formatTokens(tokens.output),
                            )
                        }
                        UsageMetricRow(
                            label = stringResource(R.string.usage_cost),
                            value = UsageCalendar.costText(diagnostics.cost ?: 0.0),
                        )
                    }
                }
            }
        },
        confirmButton = { QuietButton(stringResource(R.string.close), onClick = onDismiss) },
    )
}

@Composable
private fun UsageMetricRow(label: String, value: String) {
    val colors = Bangent.colors
    Row(
        Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            label,
            style = TextStyles.caption,
            color = colors.ink2,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f).padding(end = 12.dp),
        )
        Text(value, style = TextStyles.mono, color = colors.ink, maxLines = 1)
    }
}

/** One plain table: a name column, then tokens, cost and calls in mono. */
@Composable
private fun Table(title: String, column: String, rows: List<Triple<String, String?, UsageTotalsDto>>) {
    val colors = Bangent.colors
    val locale = LocalConfiguration.current.primaryLocale()
    val count = remember(locale) { NumberFormat.getIntegerInstance(locale) }
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(title, style = TextStyles.heading, color = colors.ink, modifier = Modifier.padding(bottom = 4.dp))
        Row(Modifier.fillMaxWidth()) {
            SectionLabel(column, Modifier.weight(1f))
            Header(stringResource(R.string.usage_tokens))
            Header(stringResource(R.string.usage_cost))
            Header(stringResource(R.string.usage_calls))
        }
        rows.forEach { (name, detail, totals) ->
            Row(Modifier.fillMaxWidth().heightIn(min = 36.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(name, style = TextStyles.body, color = colors.ink, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    detail?.let { Text(it, style = TextStyles.caption, color = colors.ink2, maxLines = 1) }
                }
                Value(formatTokens(totals.tokens.total))
                Value(UsageCalendar.costText(totals.cost))
                Value(count.format(totals.calls))
            }
        }
    }
}

@Composable
private fun Header(text: String) {
    Text(text, style = TextStyles.caption, color = Bangent.colors.ink2, textAlign = TextAlign.End, maxLines = 1, modifier = Modifier.width(76.dp))
}

@Composable
private fun Value(text: String) {
    Text(text, style = TextStyles.mono, color = Bangent.colors.ink, textAlign = TextAlign.End, maxLines = 1, modifier = Modifier.width(76.dp))
}
