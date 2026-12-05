package dev.bangent.app.ui.components

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlin.math.PI
import kotlin.math.sin

/** A soft lattice that breathes while Pi works, in place of a spinner; stays calmly static when animations are off. */
@Composable
fun DotLattice(
    modifier: Modifier = Modifier,
    size: Dp = 28.dp,
    color: Color = MaterialTheme.colorScheme.primary,
    label: String? = null,
    progress: Float? = null,
) {
    val context = LocalContext.current
    val animated = remember(context) { animationsEnabled(context) }
    val semantics = if (label != null) Modifier.semantics { contentDescription = label } else Modifier
    when {
        progress != null -> StaticDotLattice(
            modifier = modifier.then(semantics),
            size = size,
            color = color,
            phase = if (animated) progress else 0.25f,
        )
        animated -> AnimatedDotLattice(modifier.then(semantics), size, color)
        else -> StaticDotLattice(modifier.then(semantics), size, color, phase = 0.25f)
    }
}

@Composable
private fun AnimatedDotLattice(modifier: Modifier, size: Dp, color: Color) {
    val transition = rememberInfiniteTransition(label = "lattice")
    val phase by transition.animateFloat(
        initialValue = 0f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 1400, easing = LinearEasing),
            repeatMode = RepeatMode.Restart,
        ),
        label = "phase",
    )
    Box(modifier) {
        Canvas(Modifier.size(size)) {
            drawLatticeDots(color, phase)
        }
    }
}

@Composable
private fun StaticDotLattice(modifier: Modifier, size: Dp, color: Color, phase: Float = 0.25f) {
    Box(modifier) {
        Canvas(Modifier.size(size)) {
            drawLatticeDots(color, phase = phase)
        }
    }
}

private fun DrawScope.drawLatticeDots(color: Color, phase: Float) {
    val cell = size.minDimension / 4f
    val radius = cell * 0.34f
    for (row in 0..2) {
        for (column in 0..2) {
            val index = row * 3 + column
            val wave = sin(2 * PI * (phase + index * 0.08f)).toFloat()
            val scale = 0.55f + 0.45f * ((wave + 1f) / 2f)
            drawCircle(
                color = color.copy(alpha = 0.35f + 0.65f * scale),
                radius = radius * scale,
                center = Offset(cell * (column + 1.5f), cell * (row + 1.5f)),
            )
        }
    }
}
