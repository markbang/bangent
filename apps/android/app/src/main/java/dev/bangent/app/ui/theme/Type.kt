package dev.bangent.app.ui.theme

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import dev.bangent.app.R

/** Geist 1.9.2, the same release the web app serves; Chinese falls back to the system CJK face. */
val GeistSans = FontFamily(
    Font(R.font.geist_regular, FontWeight.Normal),
    Font(R.font.geist_medium, FontWeight.Medium),
    Font(R.font.geist_semibold, FontWeight.SemiBold),
)

val GeistMono = FontFamily(
    Font(R.font.geist_mono_regular, FontWeight.Normal),
    Font(R.font.geist_mono_medium, FontWeight.Medium),
)

/** One 6 dp corner for controls, 8 for small panels, 12 for a menu, sheet or dialog. */
object Radius {
    val sm = RoundedCornerShape(6.dp)
    val md = RoundedCornerShape(8.dp)
    val lg = RoundedCornerShape(12.dp)
}

val BangentShapes = Shapes(
    extraSmall = Radius.sm,
    small = Radius.sm,
    medium = Radius.md,
    large = Radius.lg,
    extraLarge = Radius.lg,
)

private fun sans(size: Int, line: Int, weight: FontWeight = FontWeight.Normal, tracking: Double = 0.0) = TextStyle(
    fontFamily = GeistSans,
    fontWeight = weight,
    fontSize = size.sp,
    lineHeight = line.sp,
    letterSpacing = tracking.em,
)

/** Display 32/40, title 24/32, heading 16/24, body 15/24, control 14/20, caption and mono 13/20; nothing below 13. */
object TextStyles {
    val display = sans(32, 40, FontWeight.SemiBold, -0.04)
    val title = sans(24, 32, FontWeight.SemiBold, -0.04)
    val heading = sans(16, 24, FontWeight.SemiBold, -0.02)
    val body = sans(15, 24)
    val control = sans(14, 20, FontWeight.Medium)
    val caption = sans(13, 20)
    val mono = TextStyle(fontFamily = GeistMono, fontSize = 13.sp, lineHeight = 20.sp)
}

val BangentTypography = Typography(
    displayLarge = TextStyles.display,
    displayMedium = TextStyles.display,
    displaySmall = TextStyles.display,
    headlineLarge = TextStyles.title,
    headlineMedium = TextStyles.title,
    headlineSmall = TextStyles.title,
    titleLarge = TextStyles.heading,
    titleMedium = sans(15, 24, FontWeight.Medium),
    titleSmall = TextStyles.control,
    bodyLarge = TextStyles.body,
    bodyMedium = sans(14, 22),
    bodySmall = TextStyles.caption,
    labelLarge = TextStyles.control,
    labelMedium = sans(13, 20, FontWeight.Medium),
    labelSmall = TextStyles.caption,
)
