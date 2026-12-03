package dev.bangent.app.ui.components

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

private val BrandInk = Color(0xFF0E0E10)
private val BrandPaper = Color(0xFFF7F6F3)
private val BrandBlue = Color(0xFF2F6FE4)

@Composable
fun BrandMark(modifier: Modifier = Modifier, size: Dp = 48.dp) {
    val ink = if (MaterialTheme.colorScheme.background.luminance() < 0.5f) BrandPaper else BrandInk
    Canvas(modifier.size(size)) {
        val scale = this.size.minDimension / 256f
        val translateX = (this.size.width - 256f * scale) / 2f + (128f - 144.5f) * scale
        val translateY = (this.size.height - 256f * scale) / 2f + (128f - 122.5f) * scale
        withTransform({
            translate(translateX, translateY)
            scale(scale, scale, pivot = Offset.Zero)
        }) {
            val hair = Path().apply {
                moveTo(86f, 44f)
                cubicTo(102f, 96f, 100f, 148f, 92f, 200f)
            }
            drawPath(hair, ink, style = Stroke(width = 26f, cap = StrokeCap.Round))
            drawCircle(ink, radius = 52f, center = Offset(152f, 150f), style = Stroke(width = 24f))
            drawCircle(BrandBlue, radius = 30f, center = Offset(152f, 150f))
            drawCircle(BrandInk, radius = 9f, center = Offset(144f, 142f))
            drawCircle(BrandPaper, radius = 5f, center = Offset(163f, 161f))
        }
    }
}
