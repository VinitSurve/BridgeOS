package dev.bridgeos.app

import dev.bridgeos.app.crypto.CryptoUtils
import dev.bridgeos.app.crypto.ReplayGuard
import dev.bridgeos.app.protocol.PathSanitizer
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.security.KeyPairGenerator
import java.security.Signature
import java.security.spec.ECGenParameterSpec

class ProtocolAndCryptoTest {

    @Test
    fun canonicalJsonMatchesCrossPlatformOrdering() {
        val obj = JSONObject()
        obj.put("b", 2)
        obj.put("a", "hello")
        val nested = JSONObject()
        nested.put("z", 1)
        nested.put("m", true)
        obj.put("nested", nested)
        assertEquals(
            "{\"a\":\"hello\",\"b\":2,\"nested\":{\"m\":true,\"z\":1}}",
            CryptoUtils.canonicalJson(obj),
        )
    }

    @Test
    fun derToP1363AndBackPreservesValidEcdsaSignature() {
        val kpg = KeyPairGenerator.getInstance("EC")
        kpg.initialize(ECGenParameterSpec("secp256r1"))
        val kp = kpg.generateKeyPair()

        val payload = "BridgeOS-CrossPlatform-Vector".toByteArray(Charsets.UTF_8)
        val signer = Signature.getInstance("SHA256withECDSA")
        signer.initSign(kp.private)
        signer.update(payload)
        val der = signer.sign()

        val p1363 = CryptoUtils.derToP1363(der)
        assertEquals(64, p1363.size)

        val reconstructedDer = CryptoUtils.p1363ToDer(p1363)
        val verifier = Signature.getInstance("SHA256withECDSA")
        verifier.initVerify(kp.public)
        verifier.update(payload)
        assertTrue(verifier.verify(reconstructedDer))
        assertArrayEquals(p1363, CryptoUtils.derToP1363(reconstructedDer))
    }

    @Test
    fun replayGuardRejectsDuplicateAndExpiredNonces() {
        val guard = ReplayGuard(maxSkewMs = 60_000L, maxEntries = 50)
        val now = 1_700_000_000_000L
        assertTrue(guard.checkAndRecord("nonce-1234567890", now, now))
        assertFalse(guard.checkAndRecord("nonce-1234567890", now, now + 100))
        assertFalse(guard.checkAndRecord("nonce-expired-123", now - 120_000, now))
    }

    @Test
    fun signalingRoomIdMatchesDeterministic32CharHexAcrossOrderings() {
        val id1 = "mac-1234-uuid"
        val id2 = "android-5678-uuid"
        val r1 = CryptoUtils.sha256Hex(listOf(id1, id2).sorted().joinToString(":").toByteArray(Charsets.UTF_8)).take(32)
        val r2 = CryptoUtils.sha256Hex(listOf(id2, id1).sorted().joinToString(":").toByteArray(Charsets.UTF_8)).take(32)
        assertEquals(r1, r2)
        assertEquals(32, r1.length)
        assertTrue(r1.matches(Regex("^[a-f0-9]{32}$")))
    }

    @Test
    fun pathSanitizerBlocksTraversalAndControlChars() {
        assertEquals("/DCIM/Camera", PathSanitizer.sanitizeRemotePath("/DCIM/Camera"))
        assertEquals("/", PathSanitizer.sanitizeRemotePath("/"))
        assertNull(PathSanitizer.sanitizeRemotePath("/DCIM/../../etc/passwd"))
        assertNull(PathSanitizer.sanitizeRemotePath("../secret"))
        assertNull(PathSanitizer.sanitizeRemotePath("/foo\\bar"))
        assertNull(PathSanitizer.sanitizeRemotePath("/foo\u0000bar"))
    }
}
