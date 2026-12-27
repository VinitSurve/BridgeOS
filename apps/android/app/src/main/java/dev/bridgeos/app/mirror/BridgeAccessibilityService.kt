package dev.bridgeos.app.mirror

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.graphics.Path
import android.os.Build
import android.os.Bundle
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import org.json.JSONObject
import kotlin.math.hypot

object RemoteInputSanitizer {
    fun clampNorm(v: Double): Float = v.coerceIn(0.0, 1.0).toFloat()

    fun clampScrollDelta(v: Double): Float = v.coerceIn(-600.0, 600.0).toFloat()

    fun computeGestureDurationMs(startX: Float, startY: Float, endX: Float, endY: Float, elapsedMs: Long): Long {
        val dist = hypot((endX - startX).toDouble(), (endY - startY).toDouble())
        return if (dist < 6.0) 45L else elapsedMs.coerceIn(60L, 900L)
    }
}

class BridgeAccessibilityService : AccessibilityService() {

    companion object {
        @Volatile
        var instance: BridgeAccessibilityService? = null
            private set

        @Volatile
        var remoteSessionAuthorized: Boolean = false
    }

    private var activeStrokePath: Path? = null
    private var startX: Float = 0f
    private var startY: Float = 0f
    private var lastX: Float = 0f
    private var lastY: Float = 0f
    private var strokeStartMs: Long = 0L

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
    }

    override fun onDestroy() {
        super.onDestroy()
        instance = null
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        // No background logging of screen content
    }

    override fun onInterrupt() {}

    fun handleRemoteInput(payload: JSONObject): Boolean {
        if (!remoteSessionAuthorized) return false
        val metrics = resources.displayMetrics
        val width = metrics.widthPixels.toFloat().coerceAtLeast(1f)
        val height = metrics.heightPixels.toFloat().coerceAtLeast(1f)

        return when (payload.optString("kind")) {
            "pointer" -> {
                val nx = (RemoteInputSanitizer.clampNorm(payload.optDouble("normX", 0.5)) * width)
                    .coerceIn(1f, width - 1f)
                val ny = (RemoteInputSanitizer.clampNorm(payload.optDouble("normY", 0.5)) * height)
                    .coerceIn(1f, height - 1f)
                when (payload.optString("action")) {
                    "down" -> {
                        activeStrokePath = Path().apply { moveTo(nx, ny) }
                        startX = nx
                        startY = ny
                        lastX = nx
                        lastY = ny
                        strokeStartMs = System.currentTimeMillis()
                        true
                    }
                    "move" -> {
                        activeStrokePath?.lineTo(nx, ny)
                        lastX = nx
                        lastY = ny
                        true
                    }
                    "up" -> {
                        val path = activeStrokePath ?: Path().apply { moveTo(nx, ny) }
                        val endX = if (nx == startX && ny == startY) (nx + 0.5f).coerceAtMost(width - 1f) else nx
                        path.lineTo(endX, ny)
                        val dur = RemoteInputSanitizer.computeGestureDurationMs(
                            startX,
                            startY,
                            nx,
                            ny,
                            System.currentTimeMillis() - strokeStartMs,
                        )
                        activeStrokePath = null
                        val stroke = GestureDescription.StrokeDescription(path, 0L, dur)
                        dispatchGesture(GestureDescription.Builder().addStroke(stroke).build(), null, null)
                    }
                    else -> false
                }
            }
            "scroll" -> {
                val nx = (RemoteInputSanitizer.clampNorm(payload.optDouble("normX", 0.5)) * width)
                    .coerceIn(10f, width - 10f)
                val ny = (RemoteInputSanitizer.clampNorm(payload.optDouble("normY", 0.5)) * height)
                    .coerceIn(10f, height - 10f)
                val dx = RemoteInputSanitizer.clampScrollDelta(payload.optDouble("deltaX", 0.0))
                val dy = RemoteInputSanitizer.clampScrollDelta(payload.optDouble("deltaY", 0.0))
                val endX = (nx - dx).coerceIn(10f, width - 10f)
                val endY = (ny - dy).coerceIn(10f, height - 10f)
                val path = Path().apply {
                    moveTo(nx, ny)
                    lineTo(endX, endY)
                }
                val stroke = GestureDescription.StrokeDescription(path, 0L, 180L)
                dispatchGesture(GestureDescription.Builder().addStroke(stroke).build(), null, null)
            }
            "nav" -> {
                when (payload.optString("button")) {
                    "back" -> performGlobalAction(GLOBAL_ACTION_BACK)
                    "home" -> performGlobalAction(GLOBAL_ACTION_HOME)
                    "recents" -> performGlobalAction(GLOBAL_ACTION_RECENTS)
                    "notifications" -> performGlobalAction(GLOBAL_ACTION_NOTIFICATIONS)
                    "power" -> performGlobalAction(GLOBAL_ACTION_POWER_DIALOG)
                    else -> false
                }
            }
            "key" -> {
                val text = payload.optString("text", "")
                val keyCode = payload.optInt("keyCode", 0)
                val focused = rootInActiveWindow?.findFocus(AccessibilityNodeInfo.FOCUS_INPUT) ?: return false
                val existing = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && focused.isShowingHintText) {
                    ""
                } else {
                    focused.text?.toString() ?: ""
                }
                if (keyCode == 66) {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                        val imeAction = AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id
                        if (focused.performAction(imeAction)) return true
                    }
                }
                val updated = when {
                    keyCode == 67 && existing.isNotEmpty() -> existing.dropLast(1)
                    keyCode == 67 -> ""
                    keyCode == 66 -> "$existing\n"
                    text.isNotEmpty() -> existing + text
                    else -> return false
                }
                val args = Bundle().apply {
                    putCharSequence(
                        AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,
                        updated,
                    )
                }
                val applied = focused.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
                if (applied) {
                    val selArgs = Bundle().apply {
                        putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, updated.length)
                        putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, updated.length)
                    }
                    focused.performAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, selArgs)
                }
                applied
            }
            else -> false
        }
    }
}
