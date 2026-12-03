package dev.bangent.app.ui.theme

import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.FiniteAnimationSpec
import androidx.compose.animation.core.tween

/** The shared motion tokens: 120 ms for small state changes, 180 ms for panels, one ease. */
object Motion {
    val Ease = CubicBezierEasing(0.2f, 0f, 0f, 1f)

    fun <T> fast(): FiniteAnimationSpec<T> = tween(durationMillis = 120, easing = Ease)

    fun <T> base(): FiniteAnimationSpec<T> = tween(durationMillis = 180, easing = Ease)
}
