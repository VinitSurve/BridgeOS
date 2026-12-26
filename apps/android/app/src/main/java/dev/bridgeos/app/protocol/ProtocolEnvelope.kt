package dev.bridgeos.app.protocol

import android.util.Base64
import dev.bridgeos.app.crypto.CryptoManager
import dev.bridgeos.app.crypto.CryptoUtils
import dev.bridgeos.app.crypto.ReplayGuard
import org.json.JSONObject
import java.security.SecureRandom

object ProtocolConstants {
    const val VERSION = 1
    const val MAX_CONTROL_BYTES = 256 * 1024
    const val MAX_CLIPBOARD_BYTES = 64 * 1024
    const val MAX_FILE_CHUNK_BYTES = 256 * 1024
}

data class DecodedEnvelope(
    val id: String,
    val type: String,
    val senderId: String,
    val targetId: String?,
    val timestamp: Long,
    val nonce: String,
    val payload: JSONObject,
)

object PathSanitizer {
    fun sanitizeRemotePath(raw: String): String? {
        if (raw.isEmpty() || raw.length > 1024) return null
        if (raw.contains('\u0000') || raw.contains('\\')) return null
        val trimmed = raw.trim()
        if (trimmed == "/" || trimmed.isEmpty()) return "/"
        val segments = trimmed.split("/").filter { it.isNotEmpty() }
        for (seg in segments) {
            if (seg == "." || seg == "..") return null
            if (seg.any { it.code < 0x20 }) return null
        }
        return "/" + segments.joinToString("/")
    }
}

object ProtocolCodec {
    private val rng = SecureRandom()

    fun randomNonceB64(byteLen: Int = 18): String {
        val bytes = ByteArray(byteLen)
        rng.nextBytes(bytes)
        return Base64.encodeToString(bytes, Base64.NO_WRAP)
    }

    fun createSignedEnvelope(
        crypto: CryptoManager,
        type: String,
        senderId: String,
        targetId: String?,
        payload: JSONObject,
    ): String {
        val id = randomNonceB64(12)
        val timestamp = System.currentTimeMillis()
        val nonce = randomNonceB64(18)

        val unsigned = JSONObject().apply {
            put("v", ProtocolConstants.VERSION)
            put("id", id)
            put("type", type)
            put("senderId", senderId)
            if (targetId != null) put("targetId", targetId)
            put("timestamp", timestamp)
            put("nonce", nonce)
            put("payload", payload)
        }

        val canonical = CryptoUtils.canonicalJson(unsigned)
        val sig = crypto.signData(canonical.toByteArray(Charsets.UTF_8))
        unsigned.put("signatureB64", sig)
        return unsigned.toString()
    }

    fun verifyAndDecode(
        rawJson: String,
        crypto: CryptoManager,
        replayGuard: ReplayGuard,
    ): Result<DecodedEnvelope> {
        if (rawJson.toByteArray(Charsets.UTF_8).size > ProtocolConstants.MAX_CONTROL_BYTES) {
            return Result.failure(IllegalArgumentException("message_exceeds_max_size"))
        }
        val obj = try {
            JSONObject(rawJson)
        } catch (_: Exception) {
            return Result.failure(IllegalArgumentException("invalid_json"))
        }

        if (obj.optInt("v", -1) != ProtocolConstants.VERSION) {
            return Result.failure(IllegalArgumentException("unsupported_protocol_version"))
        }
        val id = obj.optString("id", "")
        val type = obj.optString("type", "")
        val senderId = obj.optString("senderId", "")
        val targetId = obj.optString("targetId", "").takeIf { it.isNotEmpty() }
        val timestamp = obj.optLong("timestamp", -1L)
        val nonce = obj.optString("nonce", "")
        val payload = obj.optJSONObject("payload") ?: return Result.failure(IllegalArgumentException("missing_payload"))
        val sig = obj.optString("signatureB64", "")
        if (id.isEmpty() || type.isEmpty() || senderId.isEmpty() || sig.isEmpty()) {
            return Result.failure(IllegalArgumentException("missing_required_fields"))
        }

        val trusted = crypto.isTrustedMac(senderId)
            ?: return Result.failure(SecurityException("untrusted_or_revoked_device"))

        if (!replayGuard.checkAndRecord(nonce, timestamp)) {
            return Result.failure(SecurityException("replay_or_clock_skew_rejected"))
        }

        val unsigned = JSONObject(obj.toString()).apply { remove("signatureB64") }
        val canonical = CryptoUtils.canonicalJson(unsigned)
        if (!crypto.verifySignature(trusted.publicKeySpkiB64, canonical.toByteArray(Charsets.UTF_8), sig)) {
            return Result.failure(SecurityException("invalid_signature"))
        }

        return Result.success(
            DecodedEnvelope(
                id = id,
                type = type,
                senderId = senderId,
                targetId = targetId,
                timestamp = timestamp,
                nonce = nonce,
                payload = payload,
            ),
        )
    }
}
