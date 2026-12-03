package dev.bangent.app.ui.theme

import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.FiniteAnimationSpec
import androidx.compose.animation.core.SpringSpec
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween

/**
 * Small state changes (fades, a turning chevron) use the shared eased tweens: 120 ms or 180 ms.
 * Spatial change settles with a soft spring, which keeps its velocity when reversed mid-flight.
 * Material3 1.4.0 keeps its expressive motion scheme internal, so the app carries its own springs.
 */
object Motion {
    val Ease = CubicBezierEasing(0.2f, 0f, 0f, 1f)

    fun <T> fast(): FiniteAnimationSpec<T> = tween(durationMillis = 120, easing = Ease)

    fun <T> base(): FiniteAnimationSpec<T> = tween(durationMillis = 180, easing = Ease)

    /** Screens, rows and panels moving into place. */
    fun <T> spatial(visibilityThreshold: T? = null): SpringSpec<T> =
        spring(dampingRatio = 0.8f, stiffness = 380f, visibilityThreshold = visibilityThreshold)

    /** Growing or shrinking height: no overshoot, so content below does not bounce. */
    fun <T> size(visibilityThreshold: T? = null): SpringSpec<T> =
        spring(dampingRatio = 1f, stiffness = 380f, visibilityThreshold = visibilityThreshold)

    /** A pressed control giving way under the finger. */
    fun <T> press(): SpringSpec<T> = spring(dampingRatio = 0.6f, stiffness = 800f)

    const val PressedScale = 0.96f
}
