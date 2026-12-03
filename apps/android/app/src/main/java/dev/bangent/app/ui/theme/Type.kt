package dev.bangent.app.ui.theme

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

val BangentShapes = Shapes(
    extraSmall = RoundedCornerShape(8.dp),
    small = RoundedCornerShape(12.dp),
    medium = RoundedCornerShape(18.dp),
    large = RoundedCornerShape(26.dp),
    extraLarge = RoundedCornerShape(34.dp),
)

private val Sans = FontFamily.SansSerif

private val base = Typography()

val BangentTypography = Typography(
    displayLarge = base.displayLarge.copy(fontFamily = Sans, fontWeight = FontWeight.SemiBold, letterSpacing = (-1).sp),
    displayMedium = base.displayMedium.copy(fontFamily = Sans, fontWeight = FontWeight.SemiBold, letterSpacing = (-0.75).sp),
    displaySmall = base.displaySmall.copy(fontFamily = Sans, fontWeight = FontWeight.SemiBold, letterSpacing = (-0.5).sp),
    headlineLarge = base.headlineLarge.copy(fontFamily = Sans, fontWeight = FontWeight.SemiBold, letterSpacing = (-0.5).sp),
    headlineMedium = base.headlineMedium.copy(fontFamily = Sans, fontWeight = FontWeight.SemiBold, letterSpacing = (-0.25).sp),
    headlineSmall = base.headlineSmall.copy(fontFamily = Sans),
    titleLarge = base.titleLarge.copy(fontFamily = Sans),
    titleMedium = base.titleMedium.copy(fontFamily = Sans, fontWeight = FontWeight.Medium),
    titleSmall = base.titleSmall.copy(fontFamily = Sans),
    bodyLarge = base.bodyLarge.copy(fontFamily = Sans, lineHeight = 24.sp),
    bodyMedium = base.bodyMedium.copy(fontFamily = Sans, lineHeight = 21.sp),
    bodySmall = base.bodySmall.copy(fontFamily = Sans),
    labelLarge = base.labelLarge.copy(fontFamily = Sans),
    labelMedium = base.labelMedium.copy(fontFamily = Sans),
    labelSmall = TextStyle(
        fontFamily = Sans,
        fontWeight = FontWeight.Medium,
        fontSize = 11.sp,
        lineHeight = 16.sp,
        letterSpacing = 0.4.sp,
    ),
)
