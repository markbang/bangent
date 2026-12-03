package dev.bangent.app.ui.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.bangent.app.AppContainer
import dev.bangent.app.BuildConfig
import dev.bangent.app.R
import dev.bangent.app.data.AuthState
import dev.bangent.app.data.ThemeMode
import dev.bangent.app.ui.components.SecondaryButton
import dev.bangent.app.ui.components.SectionLabel
import dev.bangent.app.ui.components.Segmented
import dev.bangent.app.ui.theme.Bangent
import dev.bangent.app.ui.theme.TextStyles

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SettingsSheet(container: AppContainer, signedIn: AuthState.SignedIn, onDismiss: () -> Unit) {
    val theme by container.theme.collectAsStateWithLifecycle()
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = Bangent.colors.surface,
        tonalElevation = 0.dp,
        shape = RoundedCornerShape(topStart = 12.dp, topEnd = 12.dp),
    ) {
        SettingsContent(
            signedIn = signedIn,
            mode = theme.mode,
            onMode = container::setThemeMode,
            onSignOut = {
                onDismiss()
                container.signOut()
            },
        )
    }
}

/** Active configuration first: who and where, then appearance as one segmented choice. No cards, no rules. */
@Composable
fun SettingsContent(signedIn: AuthState.SignedIn, mode: ThemeMode, onMode: (ThemeMode) -> Unit, onSignOut: () -> Unit) {
    val colors = Bangent.colors
    Column(
        Modifier
            .verticalScroll(rememberScrollState())
            .navigationBarsPadding()
            .padding(start = 16.dp, end = 16.dp, bottom = 24.dp),
        verticalArrangement = Arrangement.spacedBy(24.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(stringResource(R.string.settings), style = TextStyles.heading, color = colors.ink, modifier = Modifier.weight(1f))
            SecondaryButton(stringResource(R.string.sign_out), onClick = onSignOut)
        }
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            SectionLabel(stringResource(R.string.account))
            Text(signedIn.email, style = TextStyles.body, color = colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(signedIn.baseUrl, style = TextStyles.mono, color = colors.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis)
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
        Text(stringResource(R.string.version, BuildConfig.VERSION_NAME), style = TextStyles.caption, color = colors.ink2)
    }
}
