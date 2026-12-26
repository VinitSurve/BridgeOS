package dev.bridgeos.app.mirror

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.graphics.Path
import android.os.Bundle
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import org.json.JSONObject

class BridgeAccessibilityService : AccessibilityService() {

    companion object {
        @Volatile
        var instance: BridgeAccessibilityService? = null
            private set

        @Volatile
        var remoteSessionAuthorized: Boolean = false
    }

    private var activeStrokePath: Path? = null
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
        val width = metrics.widthPixels.toFloat()
        val height = metrics.heightPixels.toFloat()

        return when (payload.optString("kind")) {
            "pointer" -> {
                val nx = payload.optDouble("normX", 0.5).coerceIn(0.0, 1.0).toFloat() * width
                val ny = payload.optDouble("normY", 0.5).coerceIn(0.0, 1.0).toFloat() * height
                when (payload.optString("action")) {
                    "down" -> {
                        activeStrokePath = Path().apply { moveTo(nx, ny) }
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
                        path.lineTo(nx, ny)
                        val dur = (System.currentTimeMillis() - strokeStartMs).coerceIn(40L, 800L)
                        activeStrokePath = null
                        val stroke = GestureDescription.StrokeDescription(path, 0L, dur)
                        dispatchGesture(GestureDescription.Builder().addStroke(stroke).build(), null, null)
                    }
                    else -> false
                }
            }
            "scroll" -> {
                val nx = payload.optDouble("normX", 0.5).coerceIn(0.0, 1.0).toFloat() * width
                val ny = payload.optDouble("normY", 0.5).coerceIn(0.0, 1.0).toFloat() * height
                val dy = payload.optDouble("deltaY", 0.0).coerceIn(-600.0, 600.0).toFloat()
                val endY = (ny - dy).coerceIn(10f, height - 10f)
                val path = Path().apply {
                    moveTo(nx, ny)
                    lineTo(nx, endY)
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
                val existing = focused.text?.toString() ?: ""
                val updated = when {
                    keyCode == 67 && existing.isNotEmpty() -> existing.dropLast(1)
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
                focused.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
            }
            else -> false
        }
    }
}
