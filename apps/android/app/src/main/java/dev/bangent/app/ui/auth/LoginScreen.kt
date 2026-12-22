package dev.bangent.app.ui.auth

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Visibility
import androidx.compose.material.icons.outlined.VisibilityOff
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.bangent.app.AppContainer
import dev.bangent.app.R
import dev.bangent.app.data.AuthState
import dev.bangent.app.ui.components.BrandMark
import dev.bangent.app.ui.components.Field
import dev.bangent.app.ui.components.IconAction
import dev.bangent.app.ui.components.InlineError
import dev.bangent.app.ui.components.PrimaryButton
import dev.bangent.app.ui.components.QuietButton
import dev.bangent.app.ui.connect.AuthColumn
import dev.bangent.app.ui.failureText
import dev.bangent.app.ui.theme.Bangent
import dev.bangent.app.ui.theme.TextStyles

@Composable
fun LoginScreen(container: AppContainer, state: AuthState.Credentials) {
    LoginContent(state, { email, password ->
        if (container.session.auth.value === state) container.session.submit(email, password)
    }, container.session::changeServer) {
        SavedAccountsLink(container, enabled = !state.busy)
    }
}

/** Sign-in and first-account setup are the same page: mark, one title, two labelled fields, one action. */
@Composable
fun LoginContent(state: AuthState.Credentials, onSubmit: (String, String) -> Unit, onChangeServer: () -> Unit, footer: @Composable () -> Unit = {}) {
    val colors = Bangent.colors
    var email by rememberSaveable(state.baseUrl, state.email) { mutableStateOf(state.email) }
    var password by remember(state.baseUrl) { mutableStateOf("") }
    var revealed by rememberSaveable { mutableStateOf(false) }
    val setup = state.setupRequired
    val canSubmit = email.isNotBlank() && password.isNotBlank() && !state.busy
    val submit = { if (canSubmit) onSubmit(email, password) }
    val error = failureText(state.error)

    AuthColumn {
        BrandMark(size = 34.dp)
        Column(Modifier.padding(top = 32.dp, bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(stringResource(if (setup) R.string.setup_title else R.string.login_title), style = TextStyles.title, color = colors.ink)
            Text(stringResource(if (setup) R.string.setup_body else R.string.login_body), style = TextStyles.body, color = colors.ink2)
        }
        Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
            Field(
                value = email,
                onValueChange = { email = it },
                label = stringResource(R.string.email),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email, imeAction = ImeAction.Next, autoCorrectEnabled = false),
            )
            Field(
                value = password,
                onValueChange = { password = it },
                label = stringResource(R.string.password),
                hint = if (setup) stringResource(R.string.password_hint) else null,
                visualTransformation = if (revealed) VisualTransformation.None else PasswordVisualTransformation(),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Done),
                keyboardActions = KeyboardActions(onDone = { submit() }),
                trailing = {
                    IconAction(
                        if (revealed) Icons.Outlined.VisibilityOff else Icons.Outlined.Visibility,
                        stringResource(if (revealed) R.string.hide_password else R.string.show_password),
                        onClick = { revealed = !revealed },
                    )
                },
            )
        }
        if (error != null) InlineError(error, Modifier.padding(top = 12.dp))
        PrimaryButton(
            text = stringResource(if (setup) R.string.create_account else R.string.sign_in),
            onClick = submit,
            enabled = canSubmit,
            busy = state.busy,
            modifier = Modifier.fillMaxWidth().padding(top = 16.dp),
        )
        Row(Modifier.fillMaxWidth().padding(top = 24.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(state.baseUrl, style = TextStyles.mono, color = colors.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            QuietButton(stringResource(R.string.change_server), onClick = onChangeServer, enabled = !state.busy)
        }
        footer()
    }
}
