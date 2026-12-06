package dev.bangent.app.ui

import androidx.annotation.StringRes
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Forum
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.layout
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.dp
import dev.bangent.app.R
import dev.bangent.app.ui.components.Hairline
import dev.bangent.app.ui.components.pressScale
import dev.bangent.app.ui.theme.Bangent
import dev.bangent.app.ui.theme.TextStyles

internal enum class MainTab(val route: String, @StringRes val label: Int, val icon: ImageVector) {
    Chats("sessions", R.string.sessions_title, Icons.Outlined.Forum),
    Settings("settings", R.string.settings, Icons.Outlined.Settings),
}

@Composable
internal fun MainTabBar(selected: MainTab?, onSelect: (MainTab) -> Unit) {
    val colors = Bangent.colors
    // Keep measuring the real bar, but do not place it on details. Otherwise the outgoing
    // Chats viewport grows in the transition and LazyColumn scrolls back from a clamped end.
    val visibility = if (selected != null) Modifier else Modifier.clearAndSetSemantics {}
        .layout { measurable, constraints ->
            val bar = measurable.measure(constraints)
            layout(bar.width, bar.height) {}
        }
    val active = selected ?: MainTab.Chats
    Column(visibility.imePadding()) {
        Hairline()
        NavigationBar(containerColor = colors.surface, tonalElevation = 0.dp) {
            val itemColors = NavigationBarItemDefaults.colors(
                selectedIconColor = colors.ink,
                selectedTextColor = colors.ink,
                indicatorColor = colors.surfacePressed,
                unselectedIconColor = colors.ink2,
                unselectedTextColor = colors.ink2,
            )
            MainTab.entries.forEach { tab ->
                val interaction = remember { MutableInteractionSource() }
                NavigationBarItem(
                    selected = active == tab,
                    onClick = { onSelect(tab) },
                    icon = { Icon(tab.icon, contentDescription = null, modifier = Modifier.pressScale(interaction)) },
                    label = { Text(stringResource(tab.label), style = TextStyles.caption) },
                    modifier = Modifier.heightIn(min = 48.dp),
                    colors = itemColors,
                    interactionSource = interaction,
                )
            }
        }
    }
}
