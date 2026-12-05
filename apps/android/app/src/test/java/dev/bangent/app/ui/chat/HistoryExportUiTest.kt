package dev.bangent.app.ui.chat

import android.app.Application
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import androidx.activity.ComponentActivity
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.core.content.FileProvider
import androidx.lifecycle.viewModelScope
import androidx.test.core.app.ApplicationProvider
import dev.bangent.app.data.ExportedMarkdown
import dev.bangent.app.data.HistoryHttp
import dev.bangent.app.data.jsonAnswer
import dev.bangent.app.data.snapshot
import dev.bangent.app.data.user
import dev.bangent.app.ui.BangentPreviewSurface
import dev.bangent.app.ui.DeviceQualifiers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class, qualifiers = DeviceQualifiers.EN_LIGHT_412)
class HistoryExportUiTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun staleAndFailedReadsDoNotCopyOrLaunchShare() = HistoryHttp().use { http ->
        val stale = AtomicBoolean(true)
        http.handle { request ->
            when (request.url.encodedPath) {
                "/api/sessions/thread" -> if (request.url.queryParameter("trace") != "summary" && request.url.queryParameter("compact") == "1") {
                    jsonAnswer(snapshot(user("Never copy a partial export"), before = "host-a:3"))
                } else jsonAnswer(snapshot(user("Recent chat")))
                "/api/sessions/thread/history" -> if (stale.get()) jsonAnswer("""{"error":{"code":"stale-cursor"}}""", 409) else jsonAnswer("{}", 502)
                else -> jsonAnswer("{}", 404)
            }
        }
        val clipboard = checkNotNull(compose.activity.getSystemService(ClipboardManager::class.java))
        compose.runOnUiThread { clipboard.setPrimaryClip(ClipData.newPlainText("test", "unchanged")) }
        compose.setContent {
            val scope = rememberCoroutineScope()
            val vm = remember { ChatViewModel(http.api, "thread", scope, foreground = MutableStateFlow(false)) }
            DisposableEffect(vm) { onDispose { vm.viewModelScope.cancel() } }
            BangentPreviewSurface(darkTheme = false) { ChatScreen(vm, {}, {}, {}) }
        }
        compose.waitUntil(5000) { compose.onAllNodes(hasText("Recent chat")).fetchSemanticsNodes().isNotEmpty() }
        choose("Copy Markdown")
        val changed = "History changed. Start the export again."
        compose.waitUntil(5000) { compose.onAllNodes(hasText(changed)).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText(changed).assertIsDisplayed()
        compose.runOnUiThread { assertEquals("unchanged", clipboard.primaryClip?.getItemAt(0)?.text.toString()) }
        stale.set(false)
        choose("Share Markdown")
        val failed = "Could not read the complete history."
        compose.waitUntil(5000) { compose.onAllNodes(hasText(failed)).fetchSemanticsNodes().isNotEmpty() }
        assertNull(shadowOf(compose.activity).nextStartedActivity)
    }

    @Test
    fun largeShareUsesOneReadOnlyFileInsteadOfPuttingMarkdownInTheIntent() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val text = "长历史\n".repeat(44_000)
        val name = "完整历史.md"
        val share = MarkdownShare.prepare(context.cacheDir, ExportedMarkdown(text, name))
        try {
            val uri = share.uri(context)
            val chooser = markdownShareIntent(uri, name, "Share Markdown")
            val send = checkNotNull(chooser.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java))
            assertEquals(Intent.ACTION_SEND, send.action)
            assertEquals(uri, send.getParcelableExtra(Intent.EXTRA_STREAM, android.net.Uri::class.java))
            assertEquals(uri, chooser.clipData?.getItemAt(0)?.uri)
            assertNull(send.getStringExtra(Intent.EXTRA_TEXT))
            val grantFlags = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_PREFIX_URI_PERMISSION
            assertEquals(Intent.FLAG_GRANT_READ_URI_PERMISSION, chooser.flags and grantFlags)
            val actual = context.contentResolver.openInputStream(uri)?.bufferedReader()?.use { it.readText() }
            assertEquals(text, actual)
            val provider = context.packageManager.resolveContentProvider(uri.authority!!, 0)
            assertTrue(provider != null && !provider.exported && provider.grantUriPermissions)
            val unrelated = File(context.cacheDir, "unrelated.md")
            val unsupported = runCatching { FileProvider.getUriForFile(context, uri.authority!!, unrelated) }
            assertTrue(unsupported.exceptionOrNull() is IllegalArgumentException)
        } finally {
            share.discard()
        }
    }

    private fun choose(action: String) {
        compose.onNodeWithContentDescription("More").performClick()
        compose.onNodeWithText(action).assertIsDisplayed().performClick()
    }
}
