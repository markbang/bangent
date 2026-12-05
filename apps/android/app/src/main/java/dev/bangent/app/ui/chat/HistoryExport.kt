package dev.bangent.app.ui.chat

import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.os.PersistableBundle
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import dev.bangent.app.R
import dev.bangent.app.data.DeliveryResult
import dev.bangent.app.data.HistoryProblem
import dev.bangent.app.data.MarkdownDelivery
import dev.bangent.app.data.MarkdownExportLabels
import dev.bangent.app.data.MarkdownRead
import dev.bangent.app.data.unwrapLocalized
import dev.bangent.app.ui.components.DotLattice
import dev.bangent.app.ui.components.QuietButton
import dev.bangent.app.ui.theme.Bangent
import dev.bangent.app.ui.theme.TextStyles
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal class HistoryExport {
    var running by mutableStateOf(false)
    var message by mutableStateOf<Int?>(null)
    var offerFile by mutableStateOf(false)
    var job: Job? = null
    var start: (MarkdownDelivery) -> Unit = {}

    fun cancel() {
        if (!running) return
        job?.cancel()
        running = false
        message = R.string.history_export_cancelled
    }

    fun dismiss() {
        message = null
        offerFile = false
    }
}

@Composable
internal fun rememberHistoryExport(viewModel: ChatViewModel?, labels: MarkdownExportLabels): HistoryExport {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current.unwrapLocalized()
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val chooserLabel = stringResource(R.string.share_markdown)
    val export = remember(viewModel) { HistoryExport() }
    export.start = start@{ destination ->
        if (viewModel == null || export.running || export.job?.isActive == true) return@start
        export.dismiss()
        export.running = true
        val revision = viewModel.historyRevision
        export.job = scope.launch {
            var prepared: MarkdownShare? = null
            var issued = false
            try {
                export.message = when (val read = viewModel.readMarkdown(labels)) {
                    MarkdownRead.Empty -> R.string.history_export_empty
                    is MarkdownRead.Failed -> when (read.problem) {
                        HistoryProblem.Changed -> R.string.history_export_changed
                        HistoryProblem.NotReady -> R.string.history_not_ready
                        HistoryProblem.Limit -> R.string.history_export_limit
                        else -> R.string.history_export_failed
                    }
                    is MarkdownRead.Complete -> {
                        fun canIssue(): Boolean {
                            ensureActive()
                            return lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) && viewModel.canDeliverMarkdown(revision, read)
                        }
                        if (!canIssue()) {
                            R.string.history_export_changed
                        } else {
                            if (destination == MarkdownDelivery.ShareFile) {
                                withContext(Dispatchers.IO) {
                                    prepared = MarkdownShare.prepare(context.cacheDir, read.document)
                                }
                            }
                            if (!canIssue()) {
                                R.string.history_export_changed
                            } else when (read.document.deliver(destination) { document ->
                                if (destination == MarkdownDelivery.ShareFile) {
                                    val share = checkNotNull(prepared)
                                    val chooser = markdownShareIntent(share.uri(context), document.filename, chooserLabel)
                                    if (context !is Activity) chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                                    context.startActivity(chooser)
                                } else {
                                    val clipboard = checkNotNull(context.getSystemService(ClipboardManager::class.java))
                                    val clip = ClipData.newPlainText(document.filename, document.text)
                                    clip.description.extras = PersistableBundle().apply {
                                        putBoolean("android.content.extra.IS_SENSITIVE", true)
                                    }
                                    clipboard.setPrimaryClip(clip)
                                }
                            }) {
                                DeliveryResult.Issued -> {
                                    issued = true
                                    if (destination == MarkdownDelivery.ShareFile) R.string.history_share_opened else R.string.markdown_copied
                                }
                                DeliveryResult.TooLarge -> {
                                    export.offerFile = true
                                    R.string.history_clipboard_limit
                                }
                                DeliveryResult.Failed -> if (destination == MarkdownDelivery.ShareFile) R.string.history_share_failed else R.string.history_copy_failed
                            }
                        }
                    }
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                export.message = if (destination == MarkdownDelivery.ShareFile) R.string.history_share_failed else R.string.history_copy_failed
            } finally {
                export.running = false
                prepared?.takeUnless { issued }?.let { file ->
                    withContext(NonCancellable + Dispatchers.IO) { file.discard() }
                }
            }
        }
    }
    return export
}

@Composable
internal fun HistoryExportStatus(export: HistoryExport) {
    val message = if (export.running) R.string.history_export_reading else export.message ?: return
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 12.dp).semantics { liveRegion = LiveRegionMode.Polite },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (export.running) DotLattice(size = 16.dp, color = Bangent.colors.ink2, label = null)
        Text(stringResource(message), Modifier.weight(1f), style = TextStyles.caption, color = Bangent.colors.ink2)
        when {
            export.running -> QuietButton(stringResource(R.string.cancel), onClick = export::cancel)
            export.offerFile -> QuietButton(stringResource(R.string.share_markdown), onClick = { export.start(MarkdownDelivery.ShareFile) })
            else -> QuietButton(stringResource(R.string.close), onClick = export::dismiss)
        }
    }
}
