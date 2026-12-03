package dev.bangent.app.ui.components

import androidx.compose.animation.core.VisibilityThreshold
import androidx.compose.foundation.lazy.LazyItemScope
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.IntOffset
import dev.bangent.app.ui.theme.Motion

/** A list row that fades in or out and springs to its new place when rows around it come and go. */
fun LazyItemScope.settling(): Modifier = Modifier.animateItem(
    fadeInSpec = Motion.base(),
    placementSpec = Motion.spatial(IntOffset.VisibilityThreshold),
    fadeOutSpec = Motion.fast(),
)
