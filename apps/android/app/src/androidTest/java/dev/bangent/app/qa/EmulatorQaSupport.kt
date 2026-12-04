package dev.bangent.app.qa

import android.animation.ValueAnimator
import android.app.Activity
import android.content.Context
import android.graphics.Bitmap
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.provider.Settings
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
import java.util.concurrent.atomic.AtomicInteger

internal fun resetAppState() {
    val instrumentation = InstrumentationRegistry.getInstrumentation()
    val context = instrumentation.targetContext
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
        WindowInsetsControllerCompat(activity.window, activity.window.decorView)
            .show(WindowInsetsCompat.Type.ime())
    }
}

internal fun hideSoftKeyboard(activity: Activity) {
    InstrumentationRegistry.getInstrumentation().runOnMainSync {
        WindowInsetsControllerCompat(activity.window, activity.window.decorView)
            .hide(WindowInsetsCompat.Type.ime())
    }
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

internal fun ComposeTestRule.waitUntilContentDescription(
    description: String,
    timeoutMs: Long = 15_000L,
) = waitUntilNode(hasContentDescription(description), timeoutMs = timeoutMs)
