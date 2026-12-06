package dev.bangent.app.qa

import android.animation.ValueAnimator
import android.app.Activity
import android.content.ClipboardManager
import android.content.Context
import android.graphics.Bitmap
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.provider.Settings
import android.view.Choreographer
import android.view.accessibility.AccessibilityNodeInfo
import android.view.inputmethod.InputMethodManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.ComposeTestRule
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.test.platform.app.InstrumentationRegistry
import dev.bangent.app.AppContainer
import dev.bangent.app.BangentApp
import dev.bangent.app.data.AppLanguage
import dev.bangent.app.data.ThemeMode
import kotlinx.coroutines.cancel
import org.junit.Assert.assertTrue
import java.io.File
import java.io.FileOutputStream
import java.security.KeyStore
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

internal fun resetAppState() {
    val instrumentation = InstrumentationRegistry.getInstrumentation()
    val context = instrumentation.targetContext
    dismissSystemDialogs()
    context.getSharedPreferences("bangent", Context.MODE_PRIVATE).edit().clear().commit()
    context.getSharedPreferences("bangent_accounts", Context.MODE_PRIVATE).edit().clear().commit()
    runCatching {
        val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        if (keyStore.containsAlias("bangent.accounts.v1")) {
            keyStore.deleteEntry("bangent.accounts.v1")
        }
    }
    instrumentation.runOnMainSync {
        val app = context.applicationContext as BangentApp
        runCatching { app.container.appScope.cancel() }
        app.container = AppContainer(app)
        app.container.setThemeMode(ThemeMode.Light)
        app.container.setLanguage(AppLanguage.English)
    }
}

internal fun dismissSystemDialogs() {
    val instrumentation = InstrumentationRegistry.getInstrumentation()
    val appPackage = instrumentation.targetContext.packageName
    executeShell("settings put global hide_error_dialogs 1")
    executeShell("settings put global show_first_crash_dialog 0")
    executeShell("settings put secure anr_show_background 0")
    executeShell("am broadcast -a android.intent.action.CLOSE_SYSTEM_DIALOGS")

    val dismissButtonIds = listOf(
        "android:id/aerr_close",
        "android:id/aerr_wait",
    )
    repeat(3) {
        var dismissed = false
        val windows = runCatching { instrumentation.uiAutomation.windows }.getOrDefault(emptyList())
        for (window in windows) {
            val root = runCatching { window.root }.getOrNull() ?: continue
            val pkg = root.packageName?.toString()
            if (pkg == appPackage) continue
            for (buttonId in dismissButtonIds) {
                val nodes = runCatching { root.findAccessibilityNodeInfosByViewId(buttonId) }
                    .getOrDefault(emptyList())
                val target = nodes.firstOrNull { it.isClickable } ?: nodes.firstOrNull()
                if (target != null) {
                    runCatching { target.performAction(AccessibilityNodeInfo.ACTION_CLICK) }
                    dismissed = true
                    break
                }
            }
            if (dismissed) break
        }
        if (!dismissed) return
        SystemClock.sleep(200L)
    }
}

private fun executeShell(command: String) {
    val instrumentation = InstrumentationRegistry.getInstrumentation()
    runCatching {
        instrumentation.uiAutomation.executeShellCommand(command).use { pfd ->
            ParcelFileDescriptor.AutoCloseInputStream(pfd).use { it.readBytes() }
        }
    }
}

internal fun awaitRenderedFrames(frames: Int = 2, settleMs: Long = 120L) {
    val instrumentation = InstrumentationRegistry.getInstrumentation()
    val latch = CountDownLatch(frames.coerceAtLeast(1))
    val callback = object : Choreographer.FrameCallback {
        override fun doFrame(frameTimeNanos: Long) {
            latch.countDown()
            if (latch.count > 0) {
                Choreographer.getInstance().postFrameCallback(this)
            }
        }
    }
    instrumentation.runOnMainSync {
        Choreographer.getInstance().postFrameCallback(callback)
    }
    latch.await(2, TimeUnit.SECONDS)
    if (settleMs > 0L) SystemClock.sleep(settleMs)
}

internal fun isDeviceAnimationsEnabled(): Boolean {
    val context = InstrumentationRegistry.getInstrumentation().targetContext
    val scale = runCatching {
        Settings.Global.getFloat(
            context.contentResolver,
            Settings.Global.ANIMATOR_DURATION_SCALE,
            1f,
        )
    }.getOrDefault(1f)
    if (scale <= 0f) return false
    return runCatching { ValueAnimator.areAnimatorsEnabled() }.getOrDefault(true)
}

internal fun captureDeviceScreenshot(name: String): File {
    val instrumentation = InstrumentationRegistry.getInstrumentation()
    val targetContext = instrumentation.targetContext
    val baseDir = targetContext.getExternalFilesDir(null) ?: targetContext.filesDir
    val dir = File(baseDir, "qa-screenshots").apply { mkdirs() }
    val output = File(dir, "$name.png")

    dismissSystemDialogs()
    awaitRenderedFrames()

    var bitmap: Bitmap? = null
    for (attempt in 1..3) {
        bitmap = instrumentation.uiAutomation.takeScreenshot()
        if (bitmap != null) break
        SystemClock.sleep(250L)
    }
    val captured = checkNotNull(bitmap) { "UiAutomation.takeScreenshot() returned null for $name" }
    try {
        assertTrue(
            "Screenshot $name has invalid size ${captured.width}x${captured.height}",
            captured.width > 0 && captured.height > 0,
        )
        FileOutputStream(output).use { stream ->
            assertTrue(
                "Failed to encode screenshot $name as PNG",
                captured.compress(Bitmap.CompressFormat.PNG, 100, stream),
            )
        }
    } finally {
        captured.recycle()
    }
    assertTrue("Screenshot $name missing or empty at ${output.absolutePath}", output.exists() && output.length() > 0L)

    // Best-effort mirror to /sdcard/Download/bangent-qa for manual adb inspection.
    runCatching {
        val command =
            "sh -c 'mkdir -p /sdcard/Download/bangent-qa && cp \"${output.absolutePath}\" \"/sdcard/Download/bangent-qa/${output.name}\"'"
        instrumentation.uiAutomation.executeShellCommand(command).use { pfd ->
            ParcelFileDescriptor.AutoCloseInputStream(pfd).use { it.readBytes() }
        }
    }
    return output
}

internal fun showSoftKeyboard(activity: Activity) {
    InstrumentationRegistry.getInstrumentation().runOnMainSync {
        val target = activity.currentFocus ?: activity.window.decorView
        WindowInsetsControllerCompat(activity.window, target)
            .show(WindowInsetsCompat.Type.ime())
        val imm = activity.getSystemService(InputMethodManager::class.java)
        imm?.showSoftInput(target, InputMethodManager.SHOW_IMPLICIT)
    }
}

internal fun hideSoftKeyboard(activity: Activity) {
    InstrumentationRegistry.getInstrumentation().runOnMainSync {
        val target = activity.currentFocus ?: activity.window.decorView
        WindowInsetsControllerCompat(activity.window, target)
            .hide(WindowInsetsCompat.Type.ime())
        val imm = activity.getSystemService(InputMethodManager::class.java)
        imm?.hideSoftInputFromWindow(target.windowToken, 0)
    }
}

internal fun waitUntilImeVisible(activity: Activity, timeoutMs: Long = 6_000L): Int {
    val deadline = SystemClock.uptimeMillis() + timeoutMs
    var retried = false
    while (SystemClock.uptimeMillis() < deadline) {
        val bottom = imeInsetBottomPx(activity)
        if (bottom > 0) return bottom
        if (!retried && deadline - SystemClock.uptimeMillis() < timeoutMs - 1_000L) {
            retried = true
            dismissSystemDialogs()
            showSoftKeyboard(activity)
        }
        SystemClock.sleep(100L)
    }
    return imeInsetBottomPx(activity)
}

internal fun waitUntilImeHidden(activity: Activity, timeoutMs: Long = 3_000L) {
    val deadline = SystemClock.uptimeMillis() + timeoutMs
    while (SystemClock.uptimeMillis() < deadline) {
        if (imeInsetBottomPx(activity) == 0) return
        SystemClock.sleep(100L)
    }
}

internal fun clipboardText(): String? {
    val instrumentation = InstrumentationRegistry.getInstrumentation()
    val context = instrumentation.targetContext
    val captured = AtomicReference<String?>(null)
    instrumentation.runOnMainSync {
        val clipboard = context.getSystemService(ClipboardManager::class.java)
        val clip = clipboard?.primaryClip
        if (clip != null && clip.itemCount > 0) {
            captured.set(clip.getItemAt(0).coerceToText(context)?.toString())
        }
    }
    return captured.get()
}

internal fun statusBarInsetTopPx(activity: Activity): Int {
    val top = AtomicInteger(0)
    InstrumentationRegistry.getInstrumentation().runOnMainSync {
        val insets = ViewCompat.getRootWindowInsets(activity.window.decorView)
        top.set(insets?.getInsets(WindowInsetsCompat.Type.statusBars())?.top ?: 0)
    }
    return top.get()
}

internal fun imeInsetBottomPx(activity: Activity): Int {
    val bottom = AtomicInteger(0)
    InstrumentationRegistry.getInstrumentation().runOnMainSync {
        val insets = ViewCompat.getRootWindowInsets(activity.window.decorView)
        bottom.set(insets?.getInsets(WindowInsetsCompat.Type.ime())?.bottom ?: 0)
    }
    return bottom.get()
}

internal val navigationTab = SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Tab)

internal fun ComposeTestRule.tab(label: String) = onNode(navigationTab and hasText(label))

internal fun ComposeTestRule.waitUntilNode(
    matcher: SemanticsMatcher,
    timeoutMs: Long = 15_000L,
    useUnmergedTree: Boolean = false,
) {
    waitUntil(timeoutMillis = timeoutMs) {
        onAllNodes(matcher, useUnmergedTree = useUnmergedTree).fetchSemanticsNodes().isNotEmpty()
    }
}

internal fun ComposeTestRule.waitUntilText(
    text: String,
    substring: Boolean = false,
    timeoutMs: Long = 15_000L,
) = waitUntilNode(hasText(text, substring = substring), timeoutMs = timeoutMs)

internal fun ComposeTestRule.waitUntilTextGone(
    text: String,
    substring: Boolean = false,
    timeoutMs: Long = 15_000L,
) {
    waitUntil(timeoutMillis = timeoutMs) {
        onAllNodes(hasText(text, substring = substring)).fetchSemanticsNodes().isEmpty()
    }
}

internal fun ComposeTestRule.waitUntilContentDescription(
    description: String,
    timeoutMs: Long = 15_000L,
) = waitUntilNode(hasContentDescription(description), timeoutMs = timeoutMs)
