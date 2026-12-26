package dev.bridgeos.app.clipboard

import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.os.Build
import android.os.PersistableBundle
import dev.bridgeos.app.crypto.CryptoUtils
import dev.bridgeos.app.protocol.ProtocolConstants

class ClipboardSyncManager(
    private val context: Context,
    private val onLocalClipboardChanged: (text: String, sha256: String, bytes: Int, isSensitive: Boolean) -> Unit,
) {
    private val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager

    @Volatile
    var enabled: Boolean = true

    @Volatile
    private var lastHash: String = ""

    private val listener = ClipboardManager.OnPrimaryClipChangedListener {
        if (!enabled) return@OnPrimaryClipChangedListener
        val clip = clipboard.primaryClip ?: return@OnPrimaryClipChangedListener
        if (clip.itemCount == 0) return@OnPrimaryClipChangedListener
        val text = clip.getItemAt(0).coerceToText(context)?.toString() ?: return@OnPrimaryClipChangedListener
        val bytes = text.toByteArray(Charsets.UTF_8)
        if (bytes.isEmpty() || bytes.size > ProtocolConstants.MAX_CLIPBOARD_BYTES) return@OnPrimaryClipChangedListener
        val hash = CryptoUtils.sha256Hex(bytes)
        if (hash == lastHash) return@OnPrimaryClipChangedListener
        lastHash = hash
        val isSensitive = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            clip.description.extras?.getBoolean(ClipDescription.EXTRA_IS_SENSITIVE, false) ?: false
        } else {
            false
        }
        onLocalClipboardChanged(text, hash, bytes.size, isSensitive)
    }

    fun start() {
        clipboard.addPrimaryClipChangedListener(listener)
    }

    fun stop() {
        clipboard.removePrimaryClipChangedListener(listener)
    }

    fun applyRemoteClipboard(text: String, isSensitive: Boolean) {
        if (!enabled) return
        val bytes = text.toByteArray(Charsets.UTF_8)
        if (bytes.size > ProtocolConstants.MAX_CLIPBOARD_BYTES) return
        val hash = CryptoUtils.sha256Hex(bytes)
        if (hash == lastHash) return
        lastHash = hash
        val clip = ClipData.newPlainText("BridgeOS", text)
        if (isSensitive && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            clip.description.extras = PersistableBundle().apply {
                putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true)
            }
        }
        clipboard.setPrimaryClip(clip)
    }
}
