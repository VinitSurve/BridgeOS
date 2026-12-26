package dev.bridgeos.app

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import dev.bridgeos.app.comms.ContactsSmsProvider
import dev.bridgeos.app.crypto.CryptoManager
import dev.bridgeos.app.crypto.CryptoUtils
import dev.bridgeos.app.protocol.ProtocolCodec
import dev.bridgeos.app.storage.StorageMediaProvider
import org.json.JSONObject
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class RealDeviceIntegrationTest {

    @Test
    fun androidKeystoreIdentitySignsAndVerifiesOnDevice() {
        val ctx = InstrumentationRegistry.getInstrumentation().targetContext
        val crypto = CryptoManager(ctx)
        val id = crypto.getOrCreateIdentity()
        assertTrue(id.deviceId.startsWith("android-"))
        assertTrue(id.fingerprint.contains(":"))

        val payload = "BridgeOS-Device-Test".toByteArray(Charsets.UTF_8)
        val sig = crypto.signData(payload)
        assertTrue(crypto.verifySignature(id.publicKeySpkiB64, payload, sig))
        assertFalse(crypto.verifySignature(id.publicKeySpkiB64, "Tampered".toByteArray(), sig))
    }

    @Test
    fun probesCellularCallAudioSupportHonestlyOnRealHardware() {
        val ctx = InstrumentationRegistry.getInstrumentation().targetContext
        val comms = ContactsSmsProvider(ctx)
        val probe = comms.probeCellularCallAudioSupport()
        assertTrue(probe.note.isNotEmpty())
        android.util.Log.i("BridgeOSHardwareTest", "CellularAudioProbe supported=${probe.supported} note=${probe.note}")
    }

    @Test
    fun createsSignedProtocolEnvelopeWithKeystore() {
        val ctx = InstrumentationRegistry.getInstrumentation().targetContext
        val crypto = CryptoManager(ctx)
        val id = crypto.getOrCreateIdentity()
        val raw = ProtocolCodec.createSignedEnvelope(
            crypto = crypto,
            type = "device.telemetry",
            senderId = id.deviceId,
            targetId = "mac-test",
            payload = JSONObject().put("batteryPercent", 80),
        )
        val obj = JSONObject(raw)
        val sig = obj.getString("signatureB64")
        obj.remove("signatureB64")
        val canonical = CryptoUtils.canonicalJson(obj)
        assertTrue(crypto.verifySignature(id.publicKeySpkiB64, canonical.toByteArray(Charsets.UTF_8), sig))
    }

    @Test
    fun storageProviderListsRootDirectorySafely() {
        val ctx = InstrumentationRegistry.getInstrumentation().targetContext
        val storage = StorageMediaProvider(ctx)
        val res = storage.listDirectory("/")
        assertNotNull(res.optJSONArray("entries"))
    }
}
