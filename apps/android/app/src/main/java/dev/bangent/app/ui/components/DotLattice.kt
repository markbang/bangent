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
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlin.math.PI
import kotlin.math.sin

/** A soft lattice that breathes while Pi works, in place of a spinner. */
@Composable
fun DotLattice(
    modifier: Modifier = Modifier,
    size: Dp = 28.dp,
    color: Color = MaterialTheme.colorScheme.primary,
    label: String? = null,
) {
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
    val semantics = if (label != null) Modifier.semantics { contentDescription = label } else Modifier
    Box(modifier.then(semantics)) {
        Canvas(Modifier.size(size)) {
            val cell = this.size.minDimension / 4f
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
    }
}
