package dev.bangent.app.ui.theme

import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.FiniteAnimationSpec
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween

/**
 * Material 3 Expressive motion: spatial changes settle with a soft spring, effects fade with a quick ease.
 * Material3 1.4 keeps its MotionScheme API internal, so the app carries the same two curves itself.
 */
object Motion {
    val Emphasized = CubicBezierEasing(0.2f, 0f, 0f, 1f)

    fun <T> spatial(): FiniteAnimationSpec<T> =
        spring(dampingRatio = 0.72f, stiffness = Spring.StiffnessMediumLow)

    fun <T> fastSpatial(): FiniteAnimationSpec<T> =
        spring(dampingRatio = 0.78f, stiffness = Spring.StiffnessMedium)

    fun <T> effects(): FiniteAnimationSpec<T> = tween(durationMillis = 220, easing = Emphasized)
}
