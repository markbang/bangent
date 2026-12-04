package dev.bangent.app.ui.auth

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.bangent.app.AppContainer
import dev.bangent.app.R
import dev.bangent.app.data.AccountSummary
import dev.bangent.app.data.AuthState
import dev.bangent.app.ui.components.BrandMark
import dev.bangent.app.ui.components.InlineError
import dev.bangent.app.ui.components.PrimaryButton
import dev.bangent.app.ui.components.QuietButton
import dev.bangent.app.ui.connect.AuthColumn
import dev.bangent.app.ui.failureText
import dev.bangent.app.ui.theme.Bangent
import dev.bangent.app.ui.theme.TextStyles

@Composable
fun AccountsScreen(container: AppContainer, state: AuthState.Accounts) {
    val session = container.session
    val accounts by session.accounts.collectAsStateWithLifecycle()
    AuthColumn {
        BrandMark(size = 34.dp)
        Text(stringResource(R.string.accounts), style = TextStyles.title, modifier = Modifier.padding(top = 32.dp, bottom = 16.dp))
        failureText(state.error)?.let { InlineError(it, Modifier.padding(bottom = 12.dp)) }
        if (state.storageAvailable) {
            AccountList(accounts, active = null, onSelect = session::select)
            PrimaryButton(stringResource(R.string.add_account), onClick = session::addAccount, modifier = Modifier.fillMaxWidth().padding(top = 16.dp))
        } else {
            PrimaryButton(stringResource(R.string.retry_account_storage), onClick = session::retryStorage, modifier = Modifier.fillMaxWidth())
        }
    }
}

@Composable
fun SavedAccountsLink(container: AppContainer, enabled: Boolean) {
    val accounts by container.session.accounts.collectAsStateWithLifecycle()
    if (accounts.isNotEmpty()) {
        BackHandler(enabled = enabled, onBack = container.session::showAccounts)
        QuietButton(stringResource(R.string.saved_accounts), enabled = enabled, onClick = container.session::showAccounts)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AccountsSheet(container: AppContainer, active: String, onDismiss: () -> Unit) {
    val session = container.session
    val accounts by session.accounts.collectAsStateWithLifecycle()
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        containerColor = Bangent.colors.surface,
        tonalElevation = 0.dp,
        shape = RoundedCornerShape(topStart = 12.dp, topEnd = 12.dp),
    ) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(start = 16.dp, end = 16.dp, bottom = 24.dp)) {
            Text(stringResource(R.string.accounts), style = TextStyles.heading, modifier = Modifier.padding(bottom = 8.dp))
            AccountList(accounts, active, onSelect = {
                onDismiss()
                session.select(it)
            })
            QuietButton(stringResource(R.string.add_account), onClick = {
                onDismiss()
                session.addAccount()
            })
        }
    }
}

@Composable
private fun AccountList(accounts: List<AccountSummary>, active: String?, onSelect: (String) -> Unit) {
    val colors = Bangent.colors
    Column(Modifier.selectableGroup(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        accounts.forEach { account ->
            val selected = account.origin == active
            Row(
                Modifier.fillMaxWidth().heightIn(min = 56.dp)
                    .selectable(selected, role = Role.RadioButton, onClick = { onSelect(account.origin) })
                    .padding(horizontal = 8.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    Text(account.email, style = TextStyles.body, color = colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(account.origin, style = TextStyles.mono, color = colors.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                if (selected) Icon(Icons.Outlined.Check, contentDescription = null, tint = colors.ink)
            }
        }
    }
}
