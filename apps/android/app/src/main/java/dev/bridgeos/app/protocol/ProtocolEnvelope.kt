package dev.bridgeos.app.protocol

import android.util.Base64
import dev.bridgeos.app.crypto.CryptoManager
import dev.bridgeos.app.crypto.CryptoUtils
import dev.bridgeos.app.crypto.ReplayGuard
import org.json.JSONArray
import org.json.JSONObject
import java.security.SecureRandom

object ProtocolConstants {
    const val VERSION = 1
    const val MAX_CONTROL_BYTES = 256 * 1024
    const val MAX_DATA_BYTES = 10 * 1024 * 1024
    const val MAX_CLIPBOARD_BYTES = 64 * 1024
    const val MAX_FILE_CHUNK_BYTES = 256 * 1024
    const val MAX_WEBRTC_CHUNK_BYTES = 32 * 1024
    val DATA_HEAVY_TYPES = setOf(
        "files.transfer_chunk",
        "files.list_res",
        "files.thumbnail_res",
        "files.preview_res",
        "files.stream_res",
        "media.gallery_res",
        "media.preview_res",
        "contacts.list_res",
        "sms.threads_res",
        "sms.messages_res",
        "calls.logs_res",
        "notifications.snapshot",
    )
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
        val byteLen = rawJson.toByteArray(Charsets.UTF_8).size
        if (byteLen > ProtocolConstants.MAX_DATA_BYTES) {
            return Result.failure(IllegalArgumentException("message_exceeds_max_size"))
        }
        val obj = try {
            JSONObject(rawJson)
        } catch (_: Exception) {
            return Result.failure(IllegalArgumentException("invalid_json"))
        }
        val msgType = obj.optString("type", "")
        if (byteLen > ProtocolConstants.MAX_CONTROL_BYTES && !ProtocolConstants.DATA_HEAVY_TYPES.contains(msgType)) {
            return Result.failure(IllegalArgumentException("message_exceeds_max_size"))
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

    fun verifyAndDecodeWithPublicKey(
        rawJson: String,
        expectedPublicKeySpkiB64: String,
        verifySig: (String, ByteArray, String) -> Boolean,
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
        val version = obj.optInt("v", -1)
        if (version != ProtocolConstants.VERSION) {
            return Result.failure(IllegalArgumentException("PROTOCOL_VERSION_MISMATCH: version=$version"))
        }
        val id = obj.optString("id", "")
        val type = obj.optString("type", "")
        val senderId = obj.optString("senderId", "")
        val targetId = obj.optString("targetId", "").takeIf { it.isNotEmpty() }
        val timestamp = obj.optLong("timestamp", -1L)
        val nonce = obj.optString("nonce", "")
        val payload = obj.optJSONObject("payload")
            ?: return Result.failure(IllegalArgumentException("missing_payload"))
        val sig = obj.optString("signatureB64", "")
        if (id.isEmpty() || type.isEmpty() || senderId.isEmpty() || sig.isEmpty()) {
            return Result.failure(IllegalArgumentException("missing_required_fields"))
        }
        if (!replayGuard.checkAndRecord(nonce, timestamp)) {
            return Result.failure(SecurityException("replay_or_clock_skew_rejected"))
        }
        val unsigned = JSONObject(obj.toString()).apply { remove("signatureB64") }
        val canonical = CryptoUtils.canonicalJson(unsigned)
        if (!verifySig(expectedPublicKeySpkiB64, canonical.toByteArray(Charsets.UTF_8), sig)) {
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

data class ValidatedQrOffer(
    val macId: String,
    val macName: String,
    val model: String,
    val platform: String,
    val publicKeySpkiB64: String,
    val fingerprint: String,
    val ephemeralPubKeyB64: String,
    val challengeNonce: String,
    val expiresAt: Long,
    val endpoints: List<Pair<String, Int>>,
    val signalingUrl: String?,
)

sealed class QrValidationResult {
    data class Valid(val offer: ValidatedQrOffer) : QrValidationResult()
    data class Invalid(val code: String, val message: String) : QrValidationResult()
}

object QrOfferValidator {
    fun validateAndExtract(
        rawQrJson: String,
        verifySig: (String, ByteArray, String) -> Boolean,
        decodeBase64: (String) -> ByteArray = { Base64.decode(it, Base64.DEFAULT) },
        expectedFingerprint: String? = null,
        nowMs: Long = System.currentTimeMillis(),
    ): QrValidationResult {
        val qr = try {
            JSONObject(rawQrJson)
        } catch (e: Exception) {
            return QrValidationResult.Invalid("QR_INVALID_FORMAT", "QR_INVALID_FORMAT: Invalid JSON payload (${e.message})")
        }

        val version = qr.optInt("v", -1)
        if (version == -1) {
            return QrValidationResult.Invalid("QR_INVALID_FORMAT", "QR_INVALID_FORMAT: Missing protocol version 'v'")
        }
        if (version != ProtocolConstants.VERSION) {
            return QrValidationResult.Invalid("PROTOCOL_VERSION_MISMATCH", "PROTOCOL_VERSION_MISMATCH: Unsupported protocol version $version")
        }

        val macId = qr.optString("deviceId", "")
        val macName = qr.optString("deviceName", "")
        val platform = qr.optString("platform", "")
        val model = qr.optString("model", "Mac")
        val macPub = qr.optString("publicKeySpkiB64", "")
        val eph = qr.optString("ephemeralPubKeyB64", "")
        val challenge = qr.optString("challengeNonce", "")
        val expiresAt = qr.optLong("expiresAt", -1L)
        val endpointsArr: JSONArray? = qr.optJSONArray("lanEndpoints")
        val qrSig = qr.optString("signatureB64", "")
        val sigUrl = qr.optString("signalingUrl", "").takeIf { it.isNotEmpty() }

        if (macId.isEmpty() || macName.isEmpty() || platform.isEmpty() || macPub.isEmpty() || eph.isEmpty() || challenge.isEmpty() || expiresAt <= 0L || endpointsArr == null) {
            return QrValidationResult.Invalid("QR_INVALID_FORMAT", "QR_INVALID_FORMAT: Missing required QR pairing fields")
        }

        if (nowMs > expiresAt) {
            return QrValidationResult.Invalid("QR_EXPIRED", "QR_EXPIRED: QR pairing offer expired. Generate a fresh QR on Mac.")
        }

        val sigObj = JSONObject().apply {
            put("v", version)
            put("deviceId", macId)
            put("deviceName", macName)
            put("platform", platform)
            put("publicKeySpkiB64", macPub)
            put("ephemeralPubKeyB64", eph)
            put("challengeNonce", challenge)
            put("expiresAt", expiresAt)
            put("lanEndpoints", endpointsArr)
            if (sigUrl != null) put("signalingUrl", sigUrl)
        }
        val sigInput = CryptoUtils.canonicalJson(sigObj)
        if (qrSig.isEmpty() || !verifySig(macPub, sigInput.toByteArray(Charsets.UTF_8), qrSig)) {
            return QrValidationResult.Invalid("QR_SIGNATURE_INVALID", "QR_SIGNATURE_INVALID: QR signature verification failed. Rejecting untrusted offer.")
        }

        val fp = try {
            CryptoUtils.computeFingerprint(decodeBase64(macPub))
        } catch (e: Exception) {
            return QrValidationResult.Invalid("QR_INVALID_FORMAT", "QR_INVALID_FORMAT: Invalid public key encoding (${e.message})")
        }
        if (expectedFingerprint != null && expectedFingerprint != fp) {
            return QrValidationResult.Invalid("DEVICE_FINGERPRINT_MISMATCH", "DEVICE_FINGERPRINT_MISMATCH: Expected $expectedFingerprint but got $fp")
        }

        val endpoints = (0 until endpointsArr.length()).mapNotNull { idx ->
            val obj = endpointsArr.optJSONObject(idx) ?: return@mapNotNull null
            val h = obj.optString("host", "")
            val p = obj.optInt("port", 28184)
            if (h.isNotEmpty() && p in 1..65535) h to p else null
        }

        return QrValidationResult.Valid(
            ValidatedQrOffer(
                macId = macId,
                macName = macName,
                model = model,
                platform = platform,
                publicKeySpkiB64 = macPub,
                fingerprint = fp,
                ephemeralPubKeyB64 = eph,
                challengeNonce = challenge,
                expiresAt = expiresAt,
                endpoints = endpoints,
                signalingUrl = sigUrl,
            ),
        )
    }
}
