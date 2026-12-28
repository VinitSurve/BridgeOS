package dev.bridgeos.app

import dev.bridgeos.app.storage.DirectHttpMediaServer
import dev.bridgeos.app.storage.StorageMediaProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.net.HttpURLConnection
import java.net.URL

class DirectHttpMediaServerTest {

    @Test
    fun enforcesCsprngTokensExpiryRevocationAndRangeScoping() {
        val sampleBytes = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ".toByteArray()
        val server = DirectHttpMediaServer(
            openDescriptor = { requestedPath ->
                if (requestedPath == "/DCIM/sample.mp4") {
                    StorageMediaProvider.MediaStreamDescriptor(
                        totalBytes = sampleBytes.size.toLong(),
                        mimeType = "video/mp4",
                    ) { offset ->
                        val start = offset.toInt().coerceIn(0, sampleBytes.size)
                        ByteArrayInputStream(sampleBytes, start, sampleBytes.size - start)
                    }
                } else {
                    null
                }
            },
            port = 0,
        )
        assertTrue(server.startIfNeeded())
        try {
            val base = "http://127.0.0.1:${server.boundPort}/stream"
            val token1 = server.issueToken("/DCIM/sample.mp4", ttlMs = 60_000L)
            val token2 = server.issueToken("/DCIM/sample.mp4", ttlMs = 60_000L)
            assertEquals(64, token1.length)
            assertNotEquals(token1, token2)

            // 1. Missing token -> 403
            val unauth = (URL(base).openConnection() as HttpURLConnection)
            assertEquals(403, unauth.responseCode)

            // 2. Forged token -> 403
            val forged = (URL("$base?token=${"a".repeat(64)}").openConnection() as HttpURLConnection)
            assertEquals(403, forged.responseCode)

            // 3. Valid token Range request -> 206 Partial Content scoped to authorized path (ignores ?path= override)
            val ranged = (URL("$base?path=/etc/passwd&token=$token1").openConnection() as HttpURLConnection)
            ranged.setRequestProperty("Range", "bytes=10-15")
            assertEquals(206, ranged.responseCode)
            assertEquals("bytes 10-15/${sampleBytes.size}", ranged.getHeaderField("Content-Range"))
            assertEquals("ABCDEF", ranged.inputStream.readBytes().decodeToString())

            // 4. Expired token -> 403
            val expiredToken = server.issueToken("/DCIM/sample.mp4", ttlMs = -1000L)
            val expired = (URL("$base?token=$expiredToken").openConnection() as HttpURLConnection)
            assertEquals(403, expired.responseCode)

            // 5. Revocation invalidates active tokens -> 403
            server.revokeAll()
            val afterRevoke = (URL("$base?token=$token1").openConnection() as HttpURLConnection)
            assertEquals(403, afterRevoke.responseCode)
        } finally {
            server.stop()
        }
    }
}
