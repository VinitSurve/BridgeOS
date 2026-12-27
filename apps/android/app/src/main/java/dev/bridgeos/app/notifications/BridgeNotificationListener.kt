package dev.bridgeos.app.notifications

import android.app.Notification
import android.content.pm.PackageManager
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import org.json.JSONArray
import org.json.JSONObject

class BridgeNotificationListener : NotificationListenerService() {

    companion object {
        @Volatile
        var instance: BridgeNotificationListener? = null
            private set

        @Volatile
        var onNotificationEvent: ((action: String, item: JSONObject) -> Unit)? = null

        @Volatile
        var onListenerReady: (() -> Unit)? = null
    }

    override fun onListenerConnected() {
        super.onListenerConnected()
        instance = this
        onListenerReady?.invoke()
    }

    override fun onListenerDisconnected() {
        super.onListenerDisconnected()
        instance = null
    }

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        sbn ?: return
        if (sbn.packageName == packageName) return
        val item = toJson(sbn)
        onNotificationEvent?.invoke("posted", item)
    }

    override fun onNotificationRemoved(sbn: StatusBarNotification?) {
        sbn ?: return
        val item = toJson(sbn)
        onNotificationEvent?.invoke("removed", item)
    }

    fun getSnapshotArray(): JSONArray {
        val arr = JSONArray()
        try {
            activeNotifications?.forEach { sbn ->
                if (sbn.packageName != packageName) {
                    arr.put(toJson(sbn))
                }
            }
        } catch (_: SecurityException) {
            // Permission revoked
        }
        return arr
    }

    fun dismissByKey(key: String): Boolean {
        return try {
            cancelNotification(key)
            true
        } catch (_: Exception) {
            false
        }
    }

    private fun toJson(sbn: StatusBarNotification): JSONObject {
        val extras = sbn.notification.extras
        val title = extras?.getCharSequence(Notification.EXTRA_TITLE)?.toString() ?: ""
        val text = extras?.getCharSequence(Notification.EXTRA_TEXT)?.toString() ?: ""
        val appName = try {
            val ai = if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.TIRAMISU) {
                packageManager.getApplicationInfo(sbn.packageName, PackageManager.ApplicationInfoFlags.of(0))
            } else {
                @Suppress("DEPRECATION")
                packageManager.getApplicationInfo(sbn.packageName, 0)
            }
            packageManager.getApplicationLabel(ai).toString()
        } catch (_: Exception) {
            sbn.packageName
        }
        return JSONObject().apply {
            put("key", sbn.key)
            put("packageName", sbn.packageName)
            put("appName", appName)
            put("title", title)
            put("text", text)
            put("postedAt", sbn.postTime)
            put("isOngoing", (sbn.notification.flags and Notification.FLAG_ONGOING_EVENT) != 0)
            put("canDismiss", (sbn.notification.flags and Notification.FLAG_NO_CLEAR) == 0)
            sbn.notification.category?.let { put("category", it) }
        }
    }
}
