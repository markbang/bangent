package dev.bangent.app.ui

import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertWidthIsAtLeast
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import com.github.takahirom.roborazzi.roborazziSystemPropertyOutputDirectory
import dev.bangent.app.ui.theme.BangentTheme
import java.io.File

internal object DeviceQualifiers {
    const val EN_LIGHT_412 = "en-rUS-w412dp-h915dp-port-notnight-xhdpi"
    const val EN_DARK_412 = "en-rUS-w412dp-h915dp-port-night-xhdpi"
    const val EN_LIGHT_360 = "en-rUS-w360dp-h780dp-port-notnight-xhdpi"
    const val EN_DARK_360 = "en-rUS-w360dp-h780dp-port-night-xhdpi"
    const val ZH_LIGHT_412 = "zh-rCN-w412dp-h915dp-port-notnight-xhdpi"
    const val ZH_DARK_412 = "zh-rCN-w412dp-h915dp-port-night-xhdpi"
    const val ZH_LIGHT_360 = "zh-rCN-w360dp-h780dp-port-notnight-xhdpi"
    const val ZH_DARK_360 = "zh-rCN-w360dp-h780dp-port-night-xhdpi"
}

@Composable
internal fun BangentPreviewSurface(
    darkTheme: Boolean,
    content: @Composable () -> Unit,
) {
    BangentTheme(darkTheme = darkTheme) {
        Surface(
            modifier = Modifier.fillMaxSize(),
            color = MaterialTheme.colorScheme.background,
            content = content,
        )
    }
}

@OptIn(ExperimentalRoborazziApi::class)
internal fun previewFile(name: String): File {
    val dir = File(roborazziSystemPropertyOutputDirectory())
    dir.mkdirs()
    return File(dir, "$name.png")
}

internal fun SemanticsNodeInteraction.assertMinTouchHeight(minDp: Dp = 44.dp): SemanticsNodeInteraction =
    assertHeightIsAtLeast(minDp)

internal fun SemanticsNodeInteraction.assertMinTouchTarget(minDp: Dp = 44.dp): SemanticsNodeInteraction =
    assertWidthIsAtLeast(minDp).assertHeightIsAtLeast(minDp)
