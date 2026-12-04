package dev.bangent.app.ui.components

import android.animation.ValueAnimator
import android.content.Context
import android.provider.Settings
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.interaction.InteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import dev.bangent.app.ui.theme.Motion

/** Respects Android's reduced/disabled animations setting (`ANIMATOR_DURATION_SCALE == 0f`). */
internal fun animationsEnabled(context: Context): Boolean {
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

/**
 * Shrinks what follows in the modifier chain while [source] is pressed. Place it after the click handler:
 * the layer only redraws, so layout and the touch target stay where they are.
 */
@Composable
fun Modifier.pressScale(source: InteractionSource): Modifier {
    val context = LocalContext.current
    val animated = remember(context) { animationsEnabled(context) }
    if (!animated) return this
    val pressed by source.collectIsPressedAsState()
    val scale by animateFloatAsState(if (pressed) Motion.PressedScale else 1f, Motion.press(), label = "press")
    return graphicsLayer {
        scaleX = scale
        scaleY = scale
    }
}
