package dev.bridgeos.app.storage

import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStream
import java.net.ServerSocket
import java.net.Socket
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/**
 * Authenticated HTTP/1.1 Range server on port 28185 for zero-Base64 media streaming
 * over local Wi-Fi or USB ADB forward. Access requires a short-lived 256-bit token
 * issued only over an active, mutually ECDSA-authenticated BridgeOS session.
 */
class DirectHttpMediaServer(
    private val openDescriptor: (String) -> StorageMediaProvider.MediaStreamDescriptor?,
    val port: Int = 28185,
) {
    constructor(storageProvider: StorageMediaProvider, port: Int = 28185) : this(
        storageProvider::openMediaStreamDescriptor,
        port,
    )

    val boundPort: Int
        get() = serverSocket?.localPort ?: port
    data class TokenGrant(
        val path: String,
        val expiresAtMs: Long,
    )

    private val tokens = ConcurrentHashMap<String, TokenGrant>()
    private val random = SecureRandom()
    private val pool: ExecutorService = Executors.newCachedThreadPool()
    @Volatile
    private var serverSocket: ServerSocket? = null
    @Volatile
    private var running = false

    fun startIfNeeded(): Boolean {
        if (running && serverSocket?.isClosed == false) return true
        return try {
            val ss = ServerSocket(port)
            ss.reuseAddress = true
            serverSocket = ss
            running = true
            pool.execute { acceptLoop(ss) }
            runCatching { android.util.Log.i(TAG, "DirectHttpMediaServer listening on :$port") }
            true
        } catch (e: Exception) {
            runCatching { android.util.Log.w(TAG, "Failed to start DirectHttpMediaServer on :$port: ${e.message}") }
            false
        }
    }

    fun issueToken(path: String, ttlMs: Long = 15 * 60_000L): String {
        val bytes = ByteArray(32)
        random.nextBytes(bytes)
        val token = bytes.joinToString("") { "%02x".format(it) }
        val now = System.currentTimeMillis()
        tokens.entries.removeIf { it.value.expiresAtMs < now }
        tokens[token] = TokenGrant(path = path, expiresAtMs = now + ttlMs)
        return token
    }

    fun revokeAll() {
        tokens.clear()
    }

    fun stop() {
        running = false
        revokeAll()
        try {
            serverSocket?.close()
        } catch (_: Exception) {
        }
        serverSocket = null
    }

    private fun acceptLoop(ss: ServerSocket) {
        while (running && !ss.isClosed) {
            try {
                val client = ss.accept()
                client.soTimeout = 15_000
                client.tcpNoDelay = true
                client.sendBufferSize = 256 * 1024
                pool.execute { handleClient(client) }
            } catch (_: Exception) {
                if (!running) break
            }
        }
    }

    private fun constantTimeEquals(a: String, b: String): Boolean {
        return MessageDigest.isEqual(a.toByteArray(Charsets.UTF_8), b.toByteArray(Charsets.UTF_8))
    }

    private fun findValidGrant(suppliedToken: String): TokenGrant? {
        if (suppliedToken.isEmpty()) return null
        val now = System.currentTimeMillis()
        for ((k, grant) in tokens) {
            if (constantTimeEquals(k, suppliedToken) && grant.expiresAtMs >= now) {
                return grant
            }
        }
        return null
    }

    private fun handleClient(socket: Socket) {
        socket.use { sock ->
            try {
                val remoteAddr = sock.inetAddress
                if (remoteAddr != null && !remoteAddr.isLoopbackAddress && !remoteAddr.isSiteLocalAddress) {
                    sock.getOutputStream().write("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".toByteArray())
                    return
                }
                val reader = BufferedReader(InputStreamReader(sock.getInputStream(), Charsets.ISO_8859_1))
                val out: OutputStream = sock.getOutputStream()
                val reqLine = reader.readLine() ?: return
                val parts = reqLine.split(' ')
                if (parts.size < 2) return
                val method = parts[0].uppercase()
                val target = parts[1]

                var rangeHeader: String? = null
                var headerToken: String? = null
                while (true) {
                    val line = reader.readLine() ?: break
                    if (line.isEmpty()) break
                    val idx = line.indexOf(':')
                    if (idx > 0) {
                        val name = line.substring(0, idx).trim().lowercase()
                        val value = line.substring(idx + 1).trim()
                        if (name == "range") rangeHeader = value
                        else if (name == "x-bridge-token") headerToken = value
                    }
                }

                val query = target.substringAfter('?', "")
                val queryToken = query.split('&')
                    .firstOrNull { it.startsWith("token=") }
                    ?.removePrefix("token=")
                    ?: ""
                val token = headerToken ?: queryToken
                val grant = findValidGrant(token)
                if (grant == null) {
                    out.write("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".toByteArray())
                    return
                }

                val desc = openDescriptor(grant.path)
                if (desc == null) {
                    out.write("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".toByteArray())
                    return
                }
                val total = desc.totalBytes

                if (method == "HEAD") {
                    val hdr = "HTTP/1.1 200 OK\r\nAccept-Ranges: bytes\r\nContent-Type: ${desc.mimeType}\r\nContent-Length: $total\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n"
                    out.write(hdr.toByteArray())
                    out.flush()
                    return
                }

                var start = 0L
                var end = (total - 1).coerceAtLeast(0L)
                var isRange = false
                if (rangeHeader != null && rangeHeader.startsWith("bytes=") && total > 0) {
                    isRange = true
                    val spec = rangeHeader.removePrefix("bytes=").trim()
                    val dashIdx = spec.indexOf('-')
                    if (dashIdx >= 0) {
                        val sPart = spec.substring(0, dashIdx).trim()
                        val ePart = spec.substring(dashIdx + 1).trim()
                        start = sPart.toLongOrNull()?.coerceIn(0L, total - 1) ?: 0L
                        end = if (ePart.isEmpty()) total - 1 else (ePart.toLongOrNull()?.coerceIn(start, total - 1) ?: (total - 1))
                    }
                }

                val contentLen = if (total == 0L) 0L else (end - start + 1)
                val statusLine = if (isRange) "HTTP/1.1 206 Partial Content" else "HTTP/1.1 200 OK"
                val rangeLine = if (isRange) "Content-Range: bytes $start-$end/$total\r\n" else ""
                val hdr = "$statusLine\r\nAccept-Ranges: bytes\r\n${rangeLine}Content-Length: $contentLen\r\nContent-Type: ${desc.mimeType}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n"
                out.write(hdr.toByteArray())

                if (contentLen > 0) {
                    val stream = desc.openAtOffset(start) ?: return
                    stream.use { input ->
                        val buf = ByteArray(64 * 1024)
                        var remaining = contentLen
                        while (remaining > 0) {
                            val toRead = minOf(buf.size.toLong(), remaining).toInt()
                            val n = input.read(buf, 0, toRead)
                            if (n <= 0) break
                            out.write(buf, 0, n)
                            remaining -= n
                        }
                    }
                }
                out.flush()
            } catch (_: Exception) {
                // Client disconnected on seek/close — normal HTTP range abort
            }
        }
    }

    companion object {
        private const val TAG = "DirectHttpMediaServer"
    }
}
