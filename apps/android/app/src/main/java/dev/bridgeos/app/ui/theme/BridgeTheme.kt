package dev.bridgeos.app.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp

object BridgeColors {
    val BlueLight = Color(0xFF007AFF)
    val BlueDark = Color(0xFF0A84FF)

    val GreenLight = Color(0xFF187E2B)
    val GreenFillLight = Color(0xFF28CD41)
    val GreenDark = Color(0xFF32D74B)

    val OrangeLight = Color(0xFFC96800)
    val OrangeDark = Color(0xFFFF9F0A)

    val RedLight = Color(0xFFE02920)
    val RedDark = Color(0xFFFF453A)

    val Indigo = Color(0xFF5856D6)
    val Purple = Color(0xFFAF52DE)
    val Teal = Color(0xFF1D9BD1)

    val LightCanvas = Color(0xFFF4F4F6)
    val LightSurface = Color(0xFFFFFFFF)
    val LightFill = Color(0x18767680)
    val LightSeparator = Color(0xFFE0E0E6)
    val LightLabel = Color(0xFF1C1C1E)
    val LightSecondaryLabel = Color(0xFF525257)

    val DarkCanvas = Color(0xFF000000)
    val DarkSurface = Color(0xFF1C1C1E)
    val DarkSecondarySurface = Color(0xFF2B2B30)
    val DarkFill = Color(0x3D767680)
    val DarkSeparator = Color(0xFF38383A)
    val DarkLabel = Color(0xFFF5F5F7)
    val DarkSecondaryLabel = Color(0xFFAEAEB4)
}

private val BridgeTypography = Typography(
    headlineLarge = TextStyle(
        fontSize = 30.sp,
        lineHeight = 36.sp,
        fontWeight = FontWeight.Bold,
        letterSpacing = (-0.6).sp,
    ),
    titleLarge = TextStyle(
        fontSize = 20.sp,
        lineHeight = 26.sp,
        fontWeight = FontWeight.SemiBold,
        letterSpacing = (-0.3).sp,
    ),
    titleMedium = TextStyle(
        fontSize = 17.sp,
        lineHeight = 23.sp,
        fontWeight = FontWeight.SemiBold,
        letterSpacing = (-0.2).sp,
    ),
    bodyLarge = TextStyle(
        fontSize = 16.sp,
        lineHeight = 22.sp,
        fontWeight = FontWeight.Normal,
    ),
    bodyMedium = TextStyle(
        fontSize = 14.5.sp,
        lineHeight = 20.sp,
        fontWeight = FontWeight.Normal,
    ),
    labelLarge = TextStyle(
        fontSize = 15.5.sp,
        lineHeight = 20.sp,
        fontWeight = FontWeight.SemiBold,
    ),
    labelMedium = TextStyle(
        fontSize = 13.5.sp,
        lineHeight = 18.sp,
        fontWeight = FontWeight.SemiBold,
        letterSpacing = 0.2.sp,
    ),
    bodySmall = TextStyle(
        fontSize = 13.5.sp,
        lineHeight = 18.sp,
        fontFamily = FontFamily.Default,
    ),
)

@Composable
fun BridgeTheme(
    darkTheme: Boolean = isSystemInDarkTheme(),
    content: @Composable () -> Unit,
) {
    val colors = if (darkTheme) {
        darkColorScheme(
            primary = BridgeColors.BlueDark,
            onPrimary = Color.White,
            background = BridgeColors.DarkCanvas,
            surface = BridgeColors.DarkSurface,
            surfaceVariant = BridgeColors.DarkSecondarySurface,
            onBackground = BridgeColors.DarkLabel,
            onSurface = BridgeColors.DarkLabel,
            onSurfaceVariant = BridgeColors.DarkSecondaryLabel,
            error = BridgeColors.RedDark,
        )
    } else {
        lightColorScheme(
            primary = BridgeColors.BlueLight,
            onPrimary = Color.White,
            background = BridgeColors.LightCanvas,
            surface = BridgeColors.LightSurface,
            surfaceVariant = BridgeColors.LightCanvas,
            onBackground = BridgeColors.LightLabel,
            onSurface = BridgeColors.LightLabel,
            onSurfaceVariant = BridgeColors.LightSecondaryLabel,
            error = BridgeColors.RedLight,
        )
    }

    MaterialTheme(
        colorScheme = colors,
        typography = BridgeTypography,
        content = content,
    )
}
