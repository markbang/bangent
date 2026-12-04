package dev.bangent.app.ui.connect

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import dev.bangent.app.AppContainer
import dev.bangent.app.R
import dev.bangent.app.data.AuthState
import dev.bangent.app.ui.auth.SavedAccountsLink
import dev.bangent.app.ui.components.BrandMark
import dev.bangent.app.ui.components.Field
import dev.bangent.app.ui.components.PrimaryButton
import dev.bangent.app.ui.failureText
import dev.bangent.app.ui.theme.Bangent
import dev.bangent.app.ui.theme.TextStyles

@Composable
fun ConnectScreen(container: AppContainer, state: AuthState.Server) {
    ConnectContent(state, onConnect = container.session::connect) {
        SavedAccountsLink(container, enabled = !state.busy)
    }
}

@Composable
fun ConnectContent(state: AuthState.Server, onConnect: (String) -> Unit, footer: @Composable () -> Unit = {}) {
    var url by rememberSaveable { mutableStateOf(state.baseUrl) }
    val focus = LocalFocusManager.current
    val error = failureText(state.error)
    val connect = {
        focus.clearFocus()
        onConnect(url)
    }
    AuthColumn {
        BrandMark(size = 34.dp)
        Column(Modifier.padding(top = 32.dp, bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(stringResource(R.string.connect_title), style = TextStyles.title, color = Bangent.colors.ink)
            Text(stringResource(R.string.connect_body), style = TextStyles.body, color = Bangent.colors.ink2)
        }
        Field(
            value = url,
            onValueChange = { url = it },
            label = stringResource(R.string.instance_url),
            placeholder = stringResource(R.string.instance_hint),
            error = error != null,
            hint = error,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Go, autoCorrectEnabled = false),
            keyboardActions = KeyboardActions(onGo = { connect() }),
        )
        PrimaryButton(
            text = stringResource(R.string.connect),
            onClick = connect,
            busy = state.busy,
            enabled = url.isNotBlank(),
            modifier = Modifier.fillMaxWidth().padding(top = 16.dp),
        )
        footer()
    }
}

/** The signed-out pages' single narrow column, top-aligned so the keyboard never covers the action. */
@Composable
fun AuthColumn(content: @Composable () -> Unit) {
    Box(
        Modifier
            .fillMaxSize()
            .safeDrawingPadding()
            .imePadding()
            .verticalScroll(rememberScrollState()),
        contentAlignment = Alignment.TopCenter,
    ) {
        Column(
            Modifier
                .widthIn(max = 420.dp)
                .fillMaxWidth()
                .padding(horizontal = 24.dp, vertical = 48.dp),
        ) { content() }
    }
}
