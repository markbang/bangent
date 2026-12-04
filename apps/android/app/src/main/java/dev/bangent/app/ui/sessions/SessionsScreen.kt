package dev.bangent.app.ui.sessions

import android.text.format.DateUtils
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.BarChart
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material.icons.outlined.MoreHoriz
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.bangent.app.R
import dev.bangent.app.data.ProjectDto
import dev.bangent.app.data.SessionSummaryDto
import dev.bangent.app.ui.components.DotLattice
import dev.bangent.app.ui.components.settling
import dev.bangent.app.ui.components.pressScale
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.indication
import androidx.compose.foundation.interaction.MutableInteractionSource
import dev.bangent.app.ui.components.Field
import dev.bangent.app.ui.components.Hairline
import dev.bangent.app.ui.components.IconAction
import dev.bangent.app.ui.components.Menu
import dev.bangent.app.ui.components.MenuItem
import dev.bangent.app.ui.components.PrimaryButton
import dev.bangent.app.ui.components.QuietButton
import dev.bangent.app.ui.components.ReconnectingBanner
import dev.bangent.app.ui.theme.Bangent
import dev.bangent.app.ui.theme.Radius
import dev.bangent.app.ui.theme.TextStyles

@Composable
fun SessionsScreen(
    viewModel: SessionsViewModel,
    onOpen: (String) -> Unit,
    onSettings: () -> Unit,
    onUsage: () -> Unit,
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    SessionsScreen(state = state, actions = viewModel, onOpen = onOpen, onSettings = onSettings, onUsage = onUsage)
}

@Composable
fun SessionsScreen(
    state: SessionsUiState,
    actions: SessionsActions,
    onOpen: (String) -> Unit,
    onSettings: () -> Unit,
    onUsage: () -> Unit,
) {
    val colors = Bangent.colors
    val snackbar = remember { SnackbarHostState() }
    var renamingId by rememberSaveable { mutableStateOf<String?>(null) }
    var deletingId by rememberSaveable { mutableStateOf<String?>(null) }
    var creatingProject by rememberSaveable { mutableStateOf(false) }
    var deletingProjectId by rememberSaveable { mutableStateOf<String?>(null) }
    val renaming = renamingId?.let { id -> state.sessions.firstOrNull { it.id == id } }
    val deleting = deletingId?.let { id -> state.sessions.firstOrNull { it.id == id } }
    val deletingProject = deletingProjectId?.let { id -> state.projects.firstOrNull { it.id == id } }

    LaunchedEffect(state.error) {
        val message = state.error ?: return@LaunchedEffect
        snackbar.showSnackbar(message)
        actions.dismissError()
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
                IconAction(Icons.Outlined.Settings, stringResource(R.string.settings), onSettings)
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
            Box(Modifier.weight(1f).fillMaxWidth()) {
                when {
                    state.loading && state.sessions.isEmpty() -> DotLattice(
                        size = 24.dp,
                        color = colors.ink2,
                        label = stringResource(R.string.working),
                        modifier = Modifier.align(Alignment.Center),
                    )

                    state.visible.isEmpty() -> Column(
                        Modifier.align(Alignment.TopStart).padding(horizontal = 16.dp, vertical = 24.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        val searched = state.query.isNotBlank() || state.project != null
                        Text(stringResource(if (searched) R.string.no_results else R.string.no_chats), style = TextStyles.heading, color = colors.ink)
                        if (!searched) Text(stringResource(R.string.no_chats_body), style = TextStyles.body, color = colors.ink2)
                    }

                    else -> LazyColumn(contentPadding = PaddingValues(bottom = 96.dp)) {
                        items(state.visible, key = { it.id }) { session ->
                            SessionRow(
                                session = session,
                                project = state.projects.firstOrNull { it.id == session.project }?.name ?: session.project,
                                showProject = state.project == null || state.query.isNotBlank(),
                                onClick = { onOpen(session.id) },
                                onRename = { renamingId = session.id },
                                onArchive = { actions.archive(session.id, !session.archived) },
                                onDelete = { deletingId = session.id },
                                modifier = settling(),
                            )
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
                    }
                }
            }
        }
        NewChatButton(
            onClick = { actions.createSession(onOpen) },
            busy = state.creating,
            modifier = Modifier.align(Alignment.BottomEnd).navigationBarsPadding().padding(16.dp),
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

    deleting?.let { target ->
        AlertDialog(
            onDismissRequest = { deletingId = null },
            title = { Text(stringResource(R.string.delete_chat_title), style = TextStyles.heading) },
            text = { Text(stringResource(R.string.delete_chat_body), style = TextStyles.body, color = colors.ink2) },
            confirmButton = {
                QuietButton(stringResource(R.string.delete), danger = true, onClick = {
                    actions.delete(target.id)
                    deletingId = null
                })
            },
            dismissButton = { QuietButton(stringResource(R.string.cancel), onClick = { deletingId = null }) },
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
            if (state.showArchived) Text("· " + stringResource(R.string.archived), style = TextStyles.control, color = colors.ink2)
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
            if (scoped != null && scoped.id != "." && scoped.id != "platform") {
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
private fun SessionRow(
    session: SessionSummaryDto,
    project: String,
    showProject: Boolean,
    onClick: () -> Unit,
    onRename: () -> Unit,
    onArchive: () -> Unit,
    onDelete: () -> Unit,
    modifier: Modifier = Modifier,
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
        horizontalArrangement = Arrangement.spacedBy(8.dp),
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
                stringResource(R.string.archived).takeIf { session.archived },
            ).joinToString(" · ")
            if (details.isNotEmpty()) {
                Text(details, style = TextStyles.caption, color = colors.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        if (session.running) DotLattice(size = 14.dp, color = colors.ink2, label = stringResource(R.string.status_running))
        Box {
            IconAction(Icons.Outlined.MoreHoriz, stringResource(R.string.more), onClick = { menu = true })
            Menu(expanded = menu, onDismiss = { menu = false }) {
                MenuItem(stringResource(R.string.rename), onClick = { menu = false; onRename() })
                MenuItem(stringResource(if (session.archived) R.string.unarchive else R.string.archive), onClick = { menu = false; onArchive() })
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
