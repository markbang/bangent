package dev.bangent.app.ui.sessions

import android.text.format.DateUtils
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.VisibilityThreshold
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.indication
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Archive
import androidx.compose.material.icons.outlined.BarChart
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material.icons.outlined.MoreHoriz
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.Unarchive
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.pulltorefresh.PullToRefreshState
import androidx.compose.material3.pulltorefresh.rememberPullToRefreshState
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.bangent.app.R
import dev.bangent.app.data.ProjectDto
import dev.bangent.app.data.SessionSummaryDto
import dev.bangent.app.ui.components.DotLattice
import dev.bangent.app.ui.components.Field
import dev.bangent.app.ui.components.Hairline
import dev.bangent.app.ui.components.IconAction
import dev.bangent.app.ui.components.Menu
import dev.bangent.app.ui.components.MenuItem
import dev.bangent.app.ui.components.PrimaryButton
import dev.bangent.app.ui.components.QuietButton
import dev.bangent.app.ui.components.ReconnectingBanner
import dev.bangent.app.ui.components.Reveal
import dev.bangent.app.ui.components.animationsEnabled
import dev.bangent.app.ui.components.pressScale
import dev.bangent.app.ui.components.settling
import dev.bangent.app.ui.theme.Bangent
import dev.bangent.app.ui.theme.Motion
import dev.bangent.app.ui.theme.Radius
import dev.bangent.app.ui.theme.TextStyles
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@Composable
fun SessionsScreen(
    viewModel: SessionsViewModel,
    onOpen: (String) -> Unit,
    onUsage: () -> Unit,
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    SessionsScreen(state = state, actions = viewModel, onOpen = onOpen, onUsage = onUsage)
}

/** What the undo bar can take back: an archive or restore from a swipe, or a delete (ADR 0035). */
private sealed interface PendingUndo {
    val sessionId: String
    val token: Long

    data class Archive(override val sessionId: String, val archived: Boolean, override val token: Long) : PendingUndo
    data class Delete(override val sessionId: String, override val token: Long) : PendingUndo
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SessionsScreen(
    state: SessionsUiState,
    actions: SessionsActions,
    onOpen: (String) -> Unit,
    onUsage: () -> Unit,
) {
    val colors = Bangent.colors
    val snackbar = remember { SnackbarHostState() }
    val pullRefreshState = rememberPullToRefreshState()
    val listState = rememberLazyListState()
    var renamingId by rememberSaveable { mutableStateOf<String?>(null) }
    var creatingProject by rememberSaveable { mutableStateOf(false) }
    var deletingProjectId by rememberSaveable { mutableStateOf<String?>(null) }
    var undoBanner by remember { mutableStateOf<PendingUndo?>(null) }
    var undoSeq by remember { mutableLongStateOf(0L) }
    val renaming = renamingId?.let { id -> state.sessions.firstOrNull { it.id == id } }
    val deletingProject = deletingProjectId?.let { id -> state.projects.firstOrNull { it.id == id } }

    fun triggerSwipeArchive(sessionId: String, archived: Boolean) {
        undoSeq += 1L
        undoBanner = PendingUndo.Archive(sessionId = sessionId, archived = archived, token = undoSeq)
        actions.archive(sessionId, archived)
    }

    LaunchedEffect(state.error) {
        val message = state.error ?: return@LaunchedEffect
        undoBanner = null
        snackbar.showSnackbar(message)
        actions.dismissError()
    }

    LaunchedEffect(state.deletedId) {
        val id = state.deletedId
        if (id == null) {
            if (undoBanner is PendingUndo.Delete) undoBanner = null
            return@LaunchedEffect
        }
        undoSeq += 1L
        undoBanner = PendingUndo.Delete(sessionId = id, token = undoSeq)
    }

    LaunchedEffect(undoBanner?.token) {
        if (undoBanner !is PendingUndo.Archive) return@LaunchedEffect
        delay(UNDO_BAR_DURATION_MS)
        undoBanner = null
    }

    Box(Modifier.fillMaxSize().background(colors.paper)) {
        Column(Modifier.fillMaxSize().statusBarsPadding()) {
            Row(
                Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(start = 16.dp, end = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(stringResource(R.string.sessions_title), style = TextStyles.title, color = colors.ink, modifier = Modifier.weight(1f))
                IconAction(Icons.Outlined.Refresh, stringResource(R.string.refresh), actions::refresh)
                IconAction(Icons.Outlined.BarChart, stringResource(R.string.usage), onUsage)
            }
            ReconnectingBanner(visible = state.reconnecting)
            Field(
                value = state.query,
                onValueChange = actions::setQuery,
                label = null,
                placeholder = stringResource(R.string.search_chats),
                leading = { Icon(Icons.Outlined.Search, null, tint = colors.ink2, modifier = Modifier.size(18.dp)) },
                trailing = if (state.query.isNotEmpty()) {
                    { IconAction(Icons.Outlined.Close, stringResource(R.string.close), onClick = { actions.setQuery("") }) }
                } else {
                    null
                },
                modifier = Modifier.padding(horizontal = 16.dp),
            )
            ScopeRow(state, actions, onNewProject = { creatingProject = true }, onDeleteProject = { deletingProjectId = it.id })
            PullToRefreshBox(
                isRefreshing = state.refreshing,
                onRefresh = actions::refresh,
                state = pullRefreshState,
                modifier = Modifier.weight(1f).fillMaxWidth(),
                indicator = {
                    DotLatticePullRefreshIndicator(
                        state = pullRefreshState,
                        isRefreshing = state.refreshing,
                        modifier = Modifier.align(Alignment.TopCenter),
                    )
                },
            ) {
                val active = state.activeVisible
                val archived = state.archivedVisible
                val archivedCount = state.effectiveArchivedCount
                val showArchivedSection = archivedCount > 0 || state.showArchived
                when {
                    state.loading && state.sessions.isEmpty() -> DotLattice(
                        size = 24.dp,
                        color = colors.ink2,
                        label = stringResource(R.string.working),
                        modifier = Modifier.align(Alignment.Center),
                    )

                    active.isEmpty() && !showArchivedSection -> Column(
                        Modifier
                            .fillMaxSize()
                            .testTag(SESSIONS_LIST_TAG)
                            .verticalScroll(rememberScrollState())
                            .padding(horizontal = 16.dp, vertical = 24.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        val searched = state.query.isNotBlank() || state.project != null
                        Text(stringResource(if (searched) R.string.no_results else R.string.no_chats), style = TextStyles.heading, color = colors.ink)
                        if (!searched) Text(stringResource(R.string.no_chats_body), style = TextStyles.body, color = colors.ink2)
                    }

                    else -> LazyColumn(
                        state = listState,
                        modifier = Modifier.fillMaxSize().testTag(SESSIONS_LIST_TAG),
                        contentPadding = PaddingValues(bottom = 96.dp),
                    ) {
                        if (active.isEmpty()) {
                            item(key = "active-empty") {
                                Column(
                                    Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 16.dp),
                                    verticalArrangement = Arrangement.spacedBy(4.dp),
                                ) {
                                    val searched = state.query.isNotBlank() || state.project != null
                                    Text(
                                        stringResource(if (searched) R.string.no_results else R.string.no_chats),
                                        style = TextStyles.body,
                                        color = colors.ink2,
                                    )
                                }
                            }
                        } else {
                            items(active, key = { it.id }) { session ->
                                SwipeSessionRow(
                                    sessionId = session.id,
                                    archived = false,
                                    enabled = session.id !in state.archivingIds,
                                    actionLabel = stringResource(R.string.archive),
                                    onSwipeAction = { triggerSwipeArchive(session.id, archived = true) },
                                    modifier = settling(),
                                ) {
                                    SessionRow(
                                        session = session,
                                        project = state.projects.firstOrNull { it.id == session.project }?.name ?: session.project,
                                        showProject = state.project == null || state.query.isNotBlank(),
                                        onClick = { onOpen(session.id) },
                                        onRename = { renamingId = session.id },
                                        onArchive = { actions.archive(session.id, true) },
                                        onDelete = { actions.delete(session.id) },
                                    )
                                }
                            }
                        }
                        if (state.nextCursor != null) {
                            item(key = "more") {
                                Box(Modifier.fillMaxWidth().padding(vertical = 8.dp), contentAlignment = Alignment.Center) {
                                    if (state.loadingMore) {
                                        DotLattice(size = 16.dp, color = colors.ink2, label = null, modifier = Modifier.padding(14.dp))
                                    } else {
                                        QuietButton(stringResource(R.string.load_more), onClick = actions::loadMore)
                                    }
                                }
                            }
                        }
                        if (showArchivedSection) {
                            item(key = "archived-section") {
                                Column(Modifier.fillMaxWidth().padding(top = 8.dp)) {
                                    Hairline(Modifier.padding(horizontal = 16.dp))
                                    ArchivedSectionHeader(
                                        count = archivedCount,
                                        expanded = state.showArchived,
                                        loading = state.archivedLoading,
                                        onToggle = { actions.setShowArchived(!state.showArchived) },
                                    )
                                    Reveal(open = state.showArchived) {
                                        Column(Modifier.fillMaxWidth()) {
                                            when {
                                                archived.isEmpty() && state.archivedLoading -> Row(
                                                    Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
                                                    verticalAlignment = Alignment.CenterVertically,
                                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                                ) {
                                                    DotLattice(size = 16.dp, color = colors.ink2, label = stringResource(R.string.loading))
                                                }

                                                archived.isEmpty() -> Text(
                                                    stringResource(R.string.no_archived_chats),
                                                    style = TextStyles.caption,
                                                    color = colors.ink2,
                                                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
                                                )

                                                else -> archived.forEach { session ->
                                                    key(session.id) {
                                                        SwipeSessionRow(
                                                            sessionId = session.id,
                                                            archived = true,
                                                            enabled = session.id !in state.archivingIds,
                                                            actionLabel = stringResource(R.string.restore),
                                                            onSwipeAction = { triggerSwipeArchive(session.id, archived = false) },
                                                        ) {
                                                            SessionRow(
                                                                session = session,
                                                                project = state.projects.firstOrNull { it.id == session.project }?.name ?: session.project,
                                                                showProject = state.project == null || state.query.isNotBlank(),
                                                                onClick = { onOpen(session.id) },
                                                                onRename = { renamingId = session.id },
                                                                onArchive = { actions.archive(session.id, false) },
                                                                onDelete = { actions.delete(session.id) },
                                                                restoring = session.id in state.archivingIds,
                                                                onRestore = { actions.archive(session.id, false) },
                                                            )
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        NewChatButton(
            onClick = { actions.createSession(onOpen) },
            busy = state.creating,
            modifier = Modifier.align(Alignment.BottomEnd).navigationBarsPadding().padding(16.dp),
        )
        UndoArchiveBar(
            pending = undoBanner,
            onUndo = {
                val current = undoBanner ?: return@UndoArchiveBar
                undoBanner = null
                when (current) {
                    is PendingUndo.Archive -> actions.archive(current.sessionId, !current.archived)
                    is PendingUndo.Delete -> actions.restoreDeleted()
                }
            },
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .navigationBarsPadding()
                .padding(start = 16.dp, end = 16.dp, bottom = 80.dp),
        )
        SnackbarHost(snackbar, Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(bottom = 80.dp))
    }

    renaming?.let { target ->
        var title by rememberSaveable(target.id) { mutableStateOf(target.title) }
        AlertDialog(
            onDismissRequest = { renamingId = null },
            title = { Text(stringResource(R.string.rename_chat), style = TextStyles.heading) },
            text = { Field(value = title, onValueChange = { title = it }, label = null) },
            confirmButton = {
                PrimaryButton(stringResource(R.string.save), enabled = title.isNotBlank(), onClick = {
                    actions.rename(target.id, title)
                    renamingId = null
                })
            },
            dismissButton = { QuietButton(stringResource(R.string.cancel), onClick = { renamingId = null }) },
        )
    }

    deletingProject?.let { target ->
        var name by rememberSaveable(target.id) { mutableStateOf("") }
        AlertDialog(
            onDismissRequest = { deletingProjectId = null },
            title = { Text(stringResource(R.string.delete_project_title, target.name), style = TextStyles.heading) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text(stringResource(R.string.delete_project_body), style = TextStyles.body, color = colors.ink2)
                    Field(value = name, onValueChange = { name = it }, label = stringResource(R.string.type_to_confirm, target.name))
                }
            },
            confirmButton = {
                QuietButton(stringResource(R.string.delete_permanently), danger = true, enabled = name == target.name, onClick = {
                    actions.deleteProject(target.id)
                    deletingProjectId = null
                })
            },
            dismissButton = { QuietButton(stringResource(R.string.cancel), onClick = { deletingProjectId = null }) },
        )
    }

    if (creatingProject) {
        var name by rememberSaveable { mutableStateOf("") }
        AlertDialog(
            onDismissRequest = { creatingProject = false },
            title = { Text(stringResource(R.string.new_project), style = TextStyles.heading) },
            text = { Field(value = name, onValueChange = { name = it }, label = stringResource(R.string.project_name)) },
            confirmButton = {
                PrimaryButton(stringResource(R.string.create), enabled = name.isNotBlank(), onClick = {
                    actions.createProject(name)
                    creatingProject = false
                })
            },
            dismissButton = { QuietButton(stringResource(R.string.cancel), onClick = { creatingProject = false }) },
        )
    }
}

/** Names the project the list shows, and opens the choice of project, a new one, or archived chats. */
@Composable
private fun ScopeRow(state: SessionsUiState, actions: SessionsActions, onNewProject: () -> Unit, onDeleteProject: (ProjectDto) -> Unit) {
    val colors = Bangent.colors
    var open by remember { mutableStateOf(false) }
    val scope = state.projects.firstOrNull { it.id == state.project }?.name ?: stringResource(R.string.all_projects)
    Box(Modifier.padding(start = 8.dp, top = 8.dp)) {
        Row(
            Modifier
                .heightIn(min = 44.dp)
                .clickable(role = Role.Button) { open = true }
                .padding(horizontal = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Text(scope, style = TextStyles.control, color = colors.ink)
            Icon(Icons.Outlined.KeyboardArrowDown, null, tint = colors.ink2, modifier = Modifier.size(16.dp))
        }
        Menu(expanded = open, onDismiss = { open = false }) {
            MenuItem(stringResource(R.string.all_projects), onClick = { open = false; actions.setProject(null) })
            state.projects.forEach { project ->
                MenuItem(project.name, onClick = { open = false; actions.setProject(project.id) })
            }
            Hairline(Modifier.padding(vertical = 4.dp))
            MenuItem(stringResource(R.string.new_project), onClick = { open = false; onNewProject() })
            val scoped = state.projects.firstOrNull { it.id == state.project }
            if (scoped != null && !scoped.isHome && scoped.id != "." && scoped.id != "platform") {
                MenuItem(stringResource(R.string.delete_project), danger = true, onClick = { open = false; onDeleteProject(scoped) })
            }
            MenuItem(
                stringResource(if (state.showArchived) R.string.hide_archived else R.string.show_archived),
                onClick = { open = false; actions.setShowArchived(!state.showArchived) },
            )
        }
    }
}

@Composable
private fun ArchivedSectionHeader(
    count: Int,
    expanded: Boolean,
    loading: Boolean,
    onToggle: () -> Unit,
) {
    val colors = Bangent.colors
    val context = LocalContext.current
    val animated = remember(context) { animationsEnabled(context) }
    val targetAngle = if (expanded) 180f else 0f
    val chevronAngle by animateFloatAsState(
        targetValue = targetAngle,
        animationSpec = Motion.fast(),
        label = "archived_chevron",
    )
    val source = remember { MutableInteractionSource() }
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .testTag(ARCHIVED_TOGGLE_TAG)
            .clickable(source, indication = null, role = Role.Button, onClick = onToggle)
            .pressScale(source)
            .indication(source, LocalIndication.current)
            .padding(horizontal = 16.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Icon(
            Icons.Outlined.KeyboardArrowDown,
            contentDescription = null,
            tint = colors.ink2,
            modifier = Modifier
                .size(18.dp)
                .graphicsLayer { rotationZ = if (animated) chevronAngle else targetAngle },
        )
        Text(
            stringResource(R.string.archived),
            style = TextStyles.control,
            color = colors.ink2,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        Text(
            count.toString(),
            style = TextStyles.mono,
            color = colors.ink2,
            modifier = Modifier.testTag(ARCHIVED_COUNT_TAG),
        )
        Box(Modifier.weight(1f))
        if (loading) {
            DotLattice(size = 14.dp, color = colors.ink2, label = null)
        }
    }
}

internal const val ARCHIVED_TOGGLE_TAG = "sessions_archived_toggle"
internal const val ARCHIVED_COUNT_TAG = "sessions_archived_count"
internal const val SESSIONS_LIST_TAG = "sessions_list"
internal const val PULL_REFRESH_INDICATOR_TAG = "sessions_pull_refresh_indicator"
internal const val ARCHIVE_UNDO_BAR_TAG = "sessions_archive_undo_bar"
internal const val ARCHIVE_UNDO_BUTTON_TAG = "sessions_archive_undo_button"
private const val UNDO_BAR_DURATION_MS = 5_000L

internal fun dampedSwipeOffset(rawOffsetPx: Float, triggerPx: Float, maxDragPx: Float): Float {
    if (rawOffsetPx >= 0f) return 0f
    val distance = -rawOffsetPx
    val damped = if (distance <= triggerPx) {
        distance
    } else {
        triggerPx + (distance - triggerPx) * 0.35f
    }
    return -damped.coerceAtMost(maxDragPx)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun DotLatticePullRefreshIndicator(
    state: PullToRefreshState,
    isRefreshing: Boolean,
    modifier: Modifier = Modifier,
) {
    val colors = Bangent.colors
    val context = LocalContext.current
    val density = LocalDensity.current
    val haptic = LocalHapticFeedback.current
    val animated = remember(context) { animationsEnabled(context) }
    val progress = state.distanceFraction
    var crossedThreshold by remember { mutableStateOf(false) }

    LaunchedEffect(progress >= 1f, isRefreshing) {
        if (!isRefreshing && progress >= 1f && !crossedThreshold) {
            crossedThreshold = true
            haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
        } else if (progress < 0.85f) {
            crossedThreshold = false
        }
    }

    if (!isRefreshing && progress <= 0.02f) return
    val clamped = progress.coerceIn(0f, 1.25f)
    val offsetYPx = with(density) {
        if (isRefreshing || !animated) {
            12.dp.toPx()
        } else {
            (-16.dp + 32.dp * clamped.coerceAtMost(1.15f)).toPx()
        }
    }
    val alpha = if (isRefreshing) 1f else (clamped * 1.4f).coerceIn(0f, 1f)
    val scale = if (!animated || isRefreshing) 1f else (0.76f + 0.24f * clamped.coerceIn(0f, 1f))

    Box(
        modifier = modifier
            .testTag(PULL_REFRESH_INDICATOR_TAG)
            .graphicsLayer {
                translationY = offsetYPx
                this.alpha = alpha
                scaleX = scale
                scaleY = scale
            }
            .size(40.dp)
            .clip(CircleShape)
            .background(colors.surface)
            .border(1.dp, colors.hairline, CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        DotLattice(
            size = 20.dp,
            color = if (isRefreshing || clamped >= 1f) colors.ink else colors.ink2,
            label = if (isRefreshing) stringResource(R.string.refreshing) else null,
            progress = if (isRefreshing) null else (clamped * 0.5f).coerceIn(0f, 1f),
        )
    }
}

@Composable
private fun SwipeSessionRow(
    sessionId: String,
    archived: Boolean,
    enabled: Boolean,
    actionLabel: String,
    onSwipeAction: () -> Unit,
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit,
) {
    val colors = Bangent.colors
    val context = LocalContext.current
    val density = LocalDensity.current
    val haptic = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    val animated = remember(context) { animationsEnabled(context) }

    val triggerPx = with(density) { 84.dp.toPx() }
    val maxDragPx = with(density) { 140.dp.toPx() }
    val minFlingDistancePx = with(density) { 36.dp.toPx() }
    val flingVelocityPx = with(density) { 600.dp.toPx() }

    val offsetX = remember(sessionId, archived) { Animatable(0f) }
    var rawDragPx by remember(sessionId, archived) { mutableFloatStateOf(0f) }
    var crossedThreshold by remember(sessionId, archived) { mutableStateOf(false) }

    val draggableState = rememberDraggableState { delta ->
        if (!enabled) return@rememberDraggableState
        rawDragPx = (rawDragPx + delta).coerceAtMost(0f)
        val visual = dampedSwipeOffset(rawDragPx, triggerPx, maxDragPx)
        val nowCrossed = -visual >= triggerPx
        if (nowCrossed && !crossedThreshold) {
            crossedThreshold = true
            haptic.performHapticFeedback(HapticFeedbackType.LongPress)
        } else if (!nowCrossed && crossedThreshold) {
            crossedThreshold = false
        }
        scope.launch { offsetX.snapTo(visual) }
    }

    Box(
        modifier = modifier
            .fillMaxWidth()
            .clipToBounds()
            .testTag("session_row_$sessionId")
            .semantics {
                if (enabled) {
                    customActions = listOf(
                        CustomAccessibilityAction(actionLabel) {
                            onSwipeAction()
                            true
                        },
                    )
                }
            }
            .draggable(
                state = draggableState,
                orientation = Orientation.Horizontal,
                enabled = enabled,
                onDragStarted = {
                    rawDragPx = offsetX.value
                    crossedThreshold = -offsetX.value >= triggerPx
                    scope.launch { offsetX.stop() }
                },
                onDragStopped = { velocity ->
                    val visual = dampedSwipeOffset(rawDragPx, triggerPx, maxDragPx)
                    val distance = -visual
                    val committed = distance >= triggerPx ||
                        (velocity <= -flingVelocityPx && distance >= minFlingDistancePx)
                    val alreadyTicked = crossedThreshold
                    rawDragPx = 0f
                    crossedThreshold = false
                    if (committed) {
                        if (!alreadyTicked) {
                            haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                        }
                        onSwipeAction()
                        scope.launch { offsetX.snapTo(0f) }
                    } else {
                        scope.launch {
                            if (animated) {
                                offsetX.animateTo(0f, Motion.spatial())
                            } else {
                                offsetX.snapTo(0f)
                            }
                        }
                    }
                },
            ),
    ) {
        val revealed = offsetX.value < -0.5f
        if (revealed) {
            val engaged = -offsetX.value >= triggerPx
            Box(
                modifier = Modifier
                    .matchParentSize()
                    .background(if (engaged) colors.irisWash else colors.surface2)
                    .padding(horizontal = 20.dp),
                contentAlignment = Alignment.CenterEnd,
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Icon(
                        imageVector = if (archived) Icons.Outlined.Unarchive else Icons.Outlined.Archive,
                        contentDescription = null,
                        tint = if (engaged) colors.iris else colors.ink2,
                        modifier = Modifier.size(18.dp),
                    )
                    Text(
                        text = actionLabel,
                        style = TextStyles.control,
                        color = if (engaged) colors.iris else colors.ink2,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .graphicsLayer { translationX = offsetX.value }
                .background(colors.paper),
        ) {
            content()
        }
    }
}

@Composable
private fun UndoArchiveBar(
    pending: PendingUndo?,
    onUndo: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Bangent.colors
    val context = LocalContext.current
    val haptic = LocalHapticFeedback.current
    val animated = remember(context) { animationsEnabled(context) }
    var lastPending by remember { mutableStateOf<PendingUndo?>(null) }
    if (pending != null) {
        lastPending = pending
    }

    AnimatedVisibility(
        visible = pending != null,
        modifier = modifier,
        enter = if (animated) {
            slideInVertically(Motion.spatial(IntOffset.VisibilityThreshold)) { it / 2 } + fadeIn(Motion.base())
        } else {
            EnterTransition.None
        },
        exit = if (animated) {
            slideOutVertically(Motion.spatial(IntOffset.VisibilityThreshold)) { it / 2 } + fadeOut(Motion.fast())
        } else {
            ExitTransition.None
        },
    ) {
        val shown = lastPending ?: return@AnimatedVisibility
        val source = remember { MutableInteractionSource() }
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .testTag(ARCHIVE_UNDO_BAR_TAG)
                .clip(Radius.md)
                .background(colors.surface)
                .border(1.dp, colors.hairline, Radius.md)
                .padding(start = 16.dp, end = 4.dp, top = 4.dp, bottom = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = stringResource(
                    when (shown) {
                        is PendingUndo.Archive -> if (shown.archived) R.string.chat_archived else R.string.chat_restored
                        is PendingUndo.Delete -> R.string.chat_deleted
                    },
                ),
                style = TextStyles.body,
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            Box(
                modifier = Modifier
                    .testTag(ARCHIVE_UNDO_BUTTON_TAG)
                    .heightIn(min = 44.dp)
                    .defaultMinSize(minWidth = 44.dp, minHeight = 44.dp)
                    .minimumInteractiveComponentSize()
                    .clickable(source, indication = null, role = Role.Button) {
                        haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                        onUndo()
                    }
                    .pressScale(source)
                    .clip(Radius.sm)
                    .indication(source, ripple(color = colors.iris))
                    .padding(horizontal = 12.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = stringResource(R.string.undo),
                    style = TextStyles.control,
                    color = colors.iris,
                    maxLines = 1,
                )
            }
        }
    }
}

@Composable
private fun SessionRow(
    session: SessionSummaryDto,
    project: String,
    showProject: Boolean,
    onClick: () -> Unit,
    onRename: () -> Unit,
    onArchive: () -> Unit,
    onDelete: () -> Unit,
    modifier: Modifier = Modifier,
    restoring: Boolean = false,
    onRestore: (() -> Unit)? = null,
) {
    val colors = Bangent.colors
    var menu by remember { mutableStateOf(false) }
    Row(
        modifier
            .fillMaxWidth()
            .heightIn(min = 60.dp)
            .clickable(onClick = onClick)
            .padding(start = 16.dp, end = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Column(Modifier.weight(1f).padding(vertical = 8.dp)) {
            Text(
                session.title.ifBlank { stringResource(R.string.new_chat) },
                style = TextStyles.body,
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            val time = if (session.updatedAt > 0) {
                DateUtils.getRelativeTimeSpanString(
                    session.updatedAt,
                    System.currentTimeMillis(),
                    DateUtils.MINUTE_IN_MILLIS,
                    DateUtils.FORMAT_ABBREV_RELATIVE,
                ).toString()
            } else {
                ""
            }
            val details = listOfNotNull(
                project.takeIf { showProject && it.isNotBlank() },
                time.takeIf { it.isNotBlank() },
            ).joinToString(" · ")
            if (details.isNotEmpty()) {
                Text(details, style = TextStyles.caption, color = colors.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        when {
            session.waiting -> Text(stringResource(R.string.status_waiting_confirmation), style = TextStyles.caption, color = colors.ember)
            session.running -> DotLattice(size = 14.dp, color = colors.ink2, label = stringResource(R.string.status_running))
            session.result?.outcome == "error" -> Text(stringResource(R.string.status_unread_error), style = TextStyles.caption, color = colors.bad)
            session.result?.outcome == "reply" -> Text(stringResource(R.string.status_unread_reply), style = TextStyles.caption, color = colors.iris)
        }
        if (onRestore != null) {
            if (restoring) {
                Box(Modifier.size(44.dp), contentAlignment = Alignment.Center) {
                    DotLattice(size = 14.dp, color = colors.ink2, label = null)
                }
            } else {
                QuietButton(
                    text = stringResource(R.string.restore),
                    onClick = onRestore,
                    modifier = Modifier.testTag("restore_session_${session.id}"),
                )
            }
        }
        Box {
            IconAction(Icons.Outlined.MoreHoriz, stringResource(R.string.more), onClick = { menu = true })
            Menu(expanded = menu, onDismiss = { menu = false }) {
                MenuItem(stringResource(R.string.rename), onClick = { menu = false; onRename() })
                MenuItem(stringResource(if (session.archived) R.string.restore else R.string.archive), onClick = { menu = false; onArchive() })
                MenuItem(stringResource(R.string.delete), danger = true, onClick = { menu = false; onDelete() })
            }
        }
    }
}

/** The one primary action of the list, within thumb reach. */
@Composable
private fun NewChatButton(onClick: () -> Unit, busy: Boolean, modifier: Modifier = Modifier) {
    val colors = Bangent.colors
    val source = remember { MutableInteractionSource() }
    Row(
        modifier
            .heightIn(min = 48.dp)
            .clickable(source, indication = null, enabled = !busy, role = Role.Button, onClick = onClick)
            .pressScale(source)
            .clip(Radius.lg)
            .background(colors.ink)
            .indication(source, LocalIndication.current)
            .padding(start = 14.dp, end = 18.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (busy) DotLattice(size = 16.dp, color = colors.surface, label = null)
        else Icon(Icons.Outlined.Add, null, tint = colors.surface, modifier = Modifier.size(18.dp))
        Text(stringResource(R.string.new_chat), style = TextStyles.control, color = colors.surface)
    }
}
