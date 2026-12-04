package dev.bangent.app.ui.components

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.rememberTransformableState
import androidx.compose.foundation.gestures.transformable
import androidx.compose.foundation.indication
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import dev.bangent.app.R
import dev.bangent.app.ui.theme.Bangent
import dev.bangent.app.ui.theme.TextStyles

/** Decodes [bytes] sampled down to fit within [maxWidth] x [maxHeight] without holding full-resolution bitmaps. */
internal fun decodeSampledBitmap(bytes: ByteArray, maxWidth: Int, maxHeight: Int): Bitmap? = runCatching {
    if (bytes.isEmpty()) return@runCatching null
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return@runCatching null
    var sample = 1
    while (bounds.outWidth / (sample * 2) >= maxWidth || bounds.outHeight / (sample * 2) >= maxHeight) {
        sample *= 2
    }
    BitmapFactory.decodeByteArray(
        bytes,
        0,
        bytes.size,
        BitmapFactory.Options().apply { inSampleSize = sample },
    )
}.getOrNull()

/**
 * Shared fullscreen image preview dialog with pinch-to-zoom, pan, DotLattice loading state,
 * and a >=44dp close target styled with Bangent tokens.
 */
@Composable
fun BitmapPreviewDialog(
    bitmap: Bitmap?,
    loading: Boolean,
    contentDescription: String,
    onDismiss: () -> Unit,
    key: Any? = bitmap,
) {
    val colors = Bangent.colors
    var scale by remember(key) { mutableFloatStateOf(1f) }
    var offset by remember(key) { mutableStateOf(Offset.Zero) }
    val transformState = rememberTransformableState { zoomChange, panChange, _ ->
        val nextScale = (scale * zoomChange).coerceIn(1f, 4f)
        scale = nextScale
        offset = if (nextScale > 1f) offset + panChange else Offset.Zero
    }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        Box(
            Modifier
                .fillMaxSize()
                .background(colors.termBg.copy(alpha = 0.95f)),
        ) {
            Box(
                Modifier
                    .fillMaxSize()
                    .clickable(
                        interactionSource = remember { MutableInteractionSource() },
                        indication = null,
                        onClick = onDismiss,
                    ),
            )
            Box(
                Modifier
                    .fillMaxSize()
                    .padding(16.dp),
                contentAlignment = Alignment.Center,
            ) {
                when {
                    loading -> DotLattice(
                        size = 24.dp,
                        color = colors.termInk,
                        label = stringResource(R.string.loading),
                    )

                    bitmap != null -> {
                        val imageBitmap = remember(bitmap) { bitmap.asImageBitmap() }
                        Image(
                            bitmap = imageBitmap,
                            contentDescription = contentDescription,
                            contentScale = ContentScale.Fit,
                            modifier = Modifier
                                .fillMaxSize()
                                .graphicsLayer {
                                    scaleX = scale
                                    scaleY = scale
                                    translationX = offset.x
                                    translationY = offset.y
                                }
                                .transformable(state = transformState),
                        )
                    }

                    else -> Text(
                        text = stringResource(R.string.reading_image_unavailable),
                        style = TextStyles.body,
                        color = colors.termInk,
                    )
                }
            }
            val closeSource = remember { MutableInteractionSource() }
            val closeLabel = stringResource(R.string.reading_close_preview)
            Box(
                Modifier
                    .align(Alignment.TopEnd)
                    .statusBarsPadding()
                    .padding(16.dp)
                    .size(48.dp)
                    .clickable(
                        interactionSource = closeSource,
                        indication = null,
                        role = Role.Button,
                        onClick = onDismiss,
                    )
                    .pressScale(closeSource)
                    .clip(CircleShape)
                    .background(colors.termBg.copy(alpha = 0.72f))
                    .border(1.dp, colors.termInk.copy(alpha = 0.24f), CircleShape)
                    .indication(closeSource, ripple(color = colors.termInk))
                    .semantics { this.contentDescription = closeLabel },
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    imageVector = Icons.Outlined.Close,
                    contentDescription = null,
                    tint = colors.termInk,
                    modifier = Modifier.size(20.dp),
                )
            }
        }
    }
}
