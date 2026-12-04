package dev.bangent.app.ui.theme

import androidx.compose.material3.ColorScheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color

/** The shared palette from `docs/design/tokens.json`: Radix Gray with Blue, Amber, Green and Red. */
@Immutable
data class BangentColors(
    val ink: Color,
    val ink2: Color,
    val inkHover: Color,
    val paper: Color,
    val surface: Color,
    val surface2: Color,
    val surfacePressed: Color,
    val hairline: Color,
    val fieldEdge: Color,
    val iris: Color,
    val irisPressed: Color,
    val irisWash: Color,
    val onIris: Color,
    val ember: Color,
    val ok: Color,
    val bad: Color,
    val scrim: Color,
    val termBg: Color,
    val termInk: Color,
    val termCaret: Color,
    /** The usage heatmap's four steps above `surface2`, from the shared tokens. */
    val heat: List<Color>,
    val dark: Boolean,
)

val LightTokens = BangentColors(
    ink = Color(0xFF202020),
    ink2 = Color(0xFF646464),
    inkHover = Color(0xFF383838),
    paper = Color(0xFFFCFCFC),
    surface = Color(0xFFFFFFFF),
    surface2 = Color(0xFFF0F0F0),
    surfacePressed = Color(0xFFE8E8E8),
    hairline = Color(0xFFE8E8E8),
    fieldEdge = Color(0xFF838383),
    iris = Color(0xFF0D74CE),
    irisPressed = Color(0xFF113264),
    irisWash = Color(0xFFF4FAFF),
    onIris = Color(0xFFFFFFFF),
    ember = Color(0xFFAB6400),
    ok = Color(0xFF218358),
    bad = Color(0xFFCE2C31),
    scrim = Color(0x66000000),
    termBg = Color(0xFF111111),
    termInk = Color(0xFFEEEEEE),
    termCaret = Color(0xFF70B8FF),
    heat = listOf(Color(0xFFADDDC0), Color(0xFF5BB98B), Color(0xFF218358), Color(0xFF193B2D)),
    dark = false,
)

val DarkTokens = BangentColors(
    ink = Color(0xFFEEEEEE),
    ink2 = Color(0xFFB4B4B4),
    inkHover = Color(0xFFCCCCCC),
    paper = Color(0xFF111111),
    surface = Color(0xFF191919),
    surface2 = Color(0xFF222222),
    surfacePressed = Color(0xFF2A2A2A),
    hairline = Color(0xFF313131),
    fieldEdge = Color(0xFF6E6E6E),
    iris = Color(0xFF70B8FF),
    irisPressed = Color(0xFFC2E6FF),
    irisWash = Color(0xFF0D2847),
    onIris = Color(0xFF111111),
    ember = Color(0xFFFFCA16),
    ok = Color(0xFF3DD68C),
    bad = Color(0xFFFF9592),
    scrim = Color(0xA3000000),
    termBg = Color(0xFF111111),
    termInk = Color(0xFFEEEEEE),
    termCaret = Color(0xFF70B8FF),
    heat = listOf(Color(0xFF174933), Color(0xFF28684A), Color(0xFF30A46C), Color(0xFF3DD68C)),
    dark = true,
)

val LocalBangentColors = staticCompositionLocalOf { LightTokens }

/**
 * Every Material role is pinned to a token so no stock widget falls back to Material's own palette:
 * the primary action is inverted ink, floating layers are `surface`, and only Blue carries meaning.
 */
fun BangentColors.toColorScheme(): ColorScheme =
    if (dark) {
        darkColorScheme(
            primary = ink,
            onPrimary = surface,
            primaryContainer = surface2,
            onPrimaryContainer = ink,
            inversePrimary = iris,
            secondary = ink2,
            onSecondary = surface,
            secondaryContainer = surface2,
            onSecondaryContainer = ink,
            tertiary = iris,
            onTertiary = onIris,
            tertiaryContainer = irisWash,
            onTertiaryContainer = iris,
            background = paper,
            onBackground = ink,
            surface = paper,
            onSurface = ink,
            surfaceVariant = surface2,
            onSurfaceVariant = ink2,
            surfaceTint = paper,
            inverseSurface = ink,
            inverseOnSurface = paper,
            error = bad,
            onError = surface,
            errorContainer = surface2,
            onErrorContainer = bad,
            outline = fieldEdge,
            outlineVariant = hairline,
            scrim = scrim,
            surfaceBright = surface,
            surfaceDim = surface2,
            surfaceContainerLowest = surface,
            surfaceContainerLow = surface,
            surfaceContainer = surface,
            surfaceContainerHigh = surface,
            surfaceContainerHighest = surface2,
        )
    } else {
        lightColorScheme(
            primary = ink,
            onPrimary = surface,
            primaryContainer = surface2,
            onPrimaryContainer = ink,
            inversePrimary = iris,
            secondary = ink2,
            onSecondary = surface,
            secondaryContainer = surface2,
            onSecondaryContainer = ink,
            tertiary = iris,
            onTertiary = onIris,
            tertiaryContainer = irisWash,
            onTertiaryContainer = iris,
            background = paper,
            onBackground = ink,
            surface = paper,
            onSurface = ink,
            surfaceVariant = surface2,
            onSurfaceVariant = ink2,
            surfaceTint = paper,
            inverseSurface = ink,
            inverseOnSurface = paper,
            error = bad,
            onError = surface,
            errorContainer = surface2,
            onErrorContainer = bad,
            outline = fieldEdge,
            outlineVariant = hairline,
            scrim = scrim,
            surfaceBright = surface,
            surfaceDim = surface2,
            surfaceContainerLowest = surface,
            surfaceContainerLow = surface,
            surfaceContainer = surface,
            surfaceContainerHigh = surface,
            surfaceContainerHighest = surface2,
        )
    }
