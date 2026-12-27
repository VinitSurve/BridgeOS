package dev.bridgeos.app.crypto

import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import org.json.JSONArray
import org.json.JSONObject
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.PublicKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.security.spec.X509EncodedKeySpec
import java.util.LinkedHashMap
import java.util.UUID
import kotlin.math.abs

data class AndroidDeviceIdentity(
    val deviceId: String,
    val deviceName: String,
    val model: String,
    val osVersion: String,
    val publicKeySpkiB64: String,
    val fingerprint: String,
)

data class PairedMacRecord(
    val deviceId: String,
    val deviceName: String,
    val publicKeySpkiB64: String,
    val fingerprint: String,
    val pairedAt: Long,
    val revoked: Boolean,
    val lastHost: String? = null,
    val lastPort: Int? = null,
    val signalingUrl: String? = null,
)

object CryptoUtils {
    /**
     * Escapes strings identically to RFC 8785 / ECMAScript JSON.stringify / Rust serde_json.
     * Note: Android AOSP org.json.JSONObject.quote() escapes '/' as '\/', which breaks
     * cross-platform ECDSA canonical JSON signatures for Base64 keys and HTTPS URLs.
     */
    fun jsonQuote(value: String): String {
        val sb = StringBuilder(value.length + 2)
        sb.append('"')
        for (ch in value) {
            when (ch) {
                '"' -> sb.append("\\\"")
                '\\' -> sb.append("\\\\")
                '\b' -> sb.append("\\b")
                '\u000C' -> sb.append("\\f")
                '\n' -> sb.append("\\n")
                '\r' -> sb.append("\\r")
                '\t' -> sb.append("\\t")
                else -> {
                    if (ch.code < 0x20) {
                        sb.append("\\u%04x".format(ch.code))
                    } else {
                        sb.append(ch)
                    }
                }
            }
        }
        sb.append('"')
        return sb.toString()
    }

    fun canonicalJson(value: Any?): String {
        return when (value) {
            null, JSONObject.NULL -> "null"
            is JSONObject -> {
                val keys = value.keys().asSequence().toList().sorted()
                val body = keys.mapNotNull { k ->
                    val v = value.opt(k)
                    if (v == null || v == JSONObject.NULL) null else "${jsonQuote(k)}:${canonicalJson(v)}"
                }.joinToString(",")
                "{$body}"
            }
            is JSONArray -> {
                val items = (0 until value.length()).map { idx -> canonicalJson(value.get(idx)) }
                "[${items.joinToString(",")}]"
            }
            is String -> jsonQuote(value)
            is Boolean, is Number -> value.toString()
            else -> jsonQuote(value.toString())
        }
    }

    fun computeFingerprint(spkiBytes: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(spkiBytes)
        return digest.take(16).joinToString(":") { "%02X".format(it) }
    }

    fun sha256Hex(bytes: ByteArray): String {
        return MessageDigest.getInstance("SHA-256").digest(bytes)
            .joinToString("") { "%02x".format(it) }
    }

    /**
     * Converts ASN.1 DER ECDSA signature into fixed 64-byte IEEE P1363 (r || s) for WebCrypto/Rust compatibility.
     */
    fun derToP1363(der: ByteArray): ByteArray {
        if (der.size < 8 || der[0] != 0x30.toByte()) {
            throw IllegalArgumentException("Invalid DER ECDSA signature")
        }
        var offset = 2
        if (der[1].toInt() and 0x80 != 0) {
            offset = 2 + (der[1].toInt() and 0x7f)
        }
        if (der[offset] != 0x02.toByte()) throw IllegalArgumentException("Missing r integer")
        val rLen = der[offset + 1].toInt() and 0xff
        val rStart = offset + 2
        val sTagIdx = rStart + rLen
        if (der[sTagIdx] != 0x02.toByte()) throw IllegalArgumentException("Missing s integer")
        val sLen = der[sTagIdx + 1].toInt() and 0xff
        val sStart = sTagIdx + 2

        val out = ByteArray(64)
        copyUnsignedInt(der, rStart, rLen, out, 0)
        copyUnsignedInt(der, sStart, sLen, out, 32)
        return out
    }

    /**
     * Converts 64-byte IEEE P1363 (r || s) signature into ASN.1 DER for Java Signature.verify().
     */
    fun p1363ToDer(p1363: ByteArray): ByteArray {
        require(p1363.size == 64) { "Expected 64-byte IEEE P1363 signature" }
        val r = toDerInt(p1363.copyOfRange(0, 32))
        val s = toDerInt(p1363.copyOfRange(32, 64))
        val totalLen = 2 + r.size + 2 + s.size
        val out = ByteArray(2 + totalLen)
        var i = 0
        out[i++] = 0x30
        out[i++] = totalLen.toByte()
        out[i++] = 0x02
        out[i++] = r.size.toByte()
        System.arraycopy(r, 0, out, i, r.size)
        i += r.size
        out[i++] = 0x02
        out[i++] = s.size.toByte()
        System.arraycopy(s, 0, out, i, s.size)
        return out
    }

    private fun copyUnsignedInt(src: ByteArray, srcOff: Int, len: Int, dst: ByteArray, dstOff: Int) {
        var sOff = srcOff
        var sLen = len
        while (sLen > 32 && src[sOff] == 0.toByte()) {
            sOff++
            sLen--
        }
        val copyLen = minOf(sLen, 32)
        System.arraycopy(src, sOff + (sLen - copyLen), dst, dstOff + (32 - copyLen), copyLen)
    }

    private fun toDerInt(raw: ByteArray): ByteArray {
        var firstNonZero = 0
        while (firstNonZero < raw.size - 1 && raw[firstNonZero] == 0.toByte()) {
            firstNonZero++
        }
        val stripped = raw.copyOfRange(firstNonZero, raw.size)
        return if ((stripped[0].toInt() and 0x80) != 0) {
            byteArrayOf(0x00) + stripped
        } else {
            stripped
        }
    }
}

class ReplayGuard(
    private val maxSkewMs: Long = 60_000L,
    private val maxEntries: Int = 4096,
) {
    private val seen = LinkedHashMap<String, Long>()

    @Synchronized
    fun checkAndRecord(nonce: String, timestampMs: Long, nowMs: Long = System.currentTimeMillis()): Boolean {
        if (nonce.length < 12 || nonce.length > 128) return false
        if (abs(nowMs - timestampMs) > maxSkewMs) return false
        val iter = seen.entries.iterator()
        while (iter.hasNext()) {
            val entry = iter.next()
            if (nowMs - entry.value > maxSkewMs) {
                iter.remove()
            } else {
                break
            }
        }
        if (seen.containsKey(nonce)) return false
        if (seen.size >= maxEntries) {
            val firstKey = seen.keys.firstOrNull()
            if (firstKey != null) seen.remove(firstKey)
        }
        seen[nonce] = timestampMs
        return true
    }
}

class CryptoManager(private val context: Context) {
    companion object {
        private const val KEYSTORE_ALIAS = "bridgeos_identity_p256"
        private const val PREFS_NAME = "bridgeos_secure_prefs"
        private const val KEY_DEVICE_ID = "device_id"
        private const val KEY_PAIRED_MACS = "paired_macs_json"
    }

    private val prefs by lazy {
        val masterKey = MasterKey.Builder(context)
            .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
            .build()
        EncryptedSharedPreferences.create(
            context,
            PREFS_NAME,
            masterKey,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
        )
    }

    fun getOrCreateIdentity(): AndroidDeviceIdentity {
        val deviceId = prefs.getString(KEY_DEVICE_ID, null) ?: run {
            val id = "android-${UUID.randomUUID()}"
            prefs.edit().putString(KEY_DEVICE_ID, id).apply()
            id
        }

        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        if (!ks.containsAlias(KEYSTORE_ALIAS)) {
            val kpg = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore")
            val spec = KeyGenParameterSpec.Builder(
                KEYSTORE_ALIAS,
                KeyProperties.PURPOSE_SIGN or KeyProperties.PURPOSE_VERIFY,
            )
                .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                .setDigests(KeyProperties.DIGEST_SHA256)
                .build()
            kpg.initialize(spec)
            kpg.generateKeyPair()
        }

        val cert = ks.getCertificate(KEYSTORE_ALIAS)
        val spki = cert.publicKey.encoded
        val pubB64 = Base64.encodeToString(spki, Base64.NO_WRAP)
        val fp = CryptoUtils.computeFingerprint(spki)

        return AndroidDeviceIdentity(
            deviceId = deviceId,
            deviceName = "${Build.MANUFACTURER} ${Build.MODEL}".trim(),
            model = Build.MODEL,
            osVersion = "Android ${Build.VERSION.RELEASE}",
            publicKeySpkiB64 = pubB64,
            fingerprint = fp,
        )
    }

    fun signData(data: ByteArray): String {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val privateKey = ks.getKey(KEYSTORE_ALIAS, null) as PrivateKey
        val sig = Signature.getInstance("SHA256withECDSA")
        sig.initSign(privateKey)
        sig.update(data)
        val der = sig.sign()
        val p1363 = CryptoUtils.derToP1363(der)
        return Base64.encodeToString(p1363, Base64.NO_WRAP)
    }

    fun verifySignature(publicKeySpkiB64: String, data: ByteArray, signatureP1363B64: String): Boolean {
        return try {
            val spkiBytes = Base64.decode(publicKeySpkiB64, Base64.DEFAULT)
            val pubKey: PublicKey = KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(spkiBytes))
            val p1363 = Base64.decode(signatureP1363B64, Base64.DEFAULT)
            val der = if (p1363.size == 64) CryptoUtils.p1363ToDer(p1363) else p1363
            val sig = Signature.getInstance("SHA256withECDSA")
            sig.initVerify(pubKey)
            sig.update(data)
            sig.verify(der)
        } catch (_: Exception) {
            false
        }
    }

    @Synchronized
    fun listPairedMacs(): List<PairedMacRecord> {
        val raw = prefs.getString(KEY_PAIRED_MACS, "[]") ?: "[]"
        val arr = JSONArray(raw)
        return (0 until arr.length()).map { idx ->
            val obj = arr.getJSONObject(idx)
            PairedMacRecord(
                deviceId = obj.getString("deviceId"),
                deviceName = obj.getString("deviceName"),
                publicKeySpkiB64 = obj.getString("publicKeySpkiB64"),
                fingerprint = obj.getString("fingerprint"),
                pairedAt = obj.getLong("pairedAt"),
                revoked = obj.optBoolean("revoked", false),
                lastHost = obj.optString("lastHost").takeIf { it.isNotEmpty() },
                lastPort = obj.optInt("lastPort", 0).takeIf { it > 0 },
                signalingUrl = obj.optString("signalingUrl").takeIf { it.isNotEmpty() },
            )
        }
    }

    @Synchronized
    fun upsertPairedMac(record: PairedMacRecord) {
        val list = listPairedMacs().filter { it.deviceId != record.deviceId }.toMutableList()
        list.add(0, record)
        savePairedList(list)
    }

    @Synchronized
    fun revokeMac(deviceId: String) {
        val updated = listPairedMacs().map {
            if (it.deviceId == deviceId) it.copy(revoked = true) else it
        }
        savePairedList(updated)
    }

    fun isTrustedMac(deviceId: String): PairedMacRecord? {
        return listPairedMacs().firstOrNull { it.deviceId == deviceId && !it.revoked }
    }

    private fun savePairedList(list: List<PairedMacRecord>) {
        val arr = JSONArray()
        list.forEach { rec ->
            arr.put(
                JSONObject().apply {
                    put("deviceId", rec.deviceId)
                    put("deviceName", rec.deviceName)
                    put("publicKeySpkiB64", rec.publicKeySpkiB64)
                    put("fingerprint", rec.fingerprint)
                    put("pairedAt", rec.pairedAt)
                    put("revoked", rec.revoked)
                    rec.lastHost?.let { put("lastHost", it) }
                    rec.lastPort?.let { put("lastPort", it) }
                    rec.signalingUrl?.let { put("signalingUrl", it) }
                },
            )
        }
        prefs.edit().putString(KEY_PAIRED_MACS, arr.toString()).apply()
    }
}
