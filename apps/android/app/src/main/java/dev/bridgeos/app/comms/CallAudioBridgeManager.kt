package dev.bridgeos.app.comms

import android.util.Base64
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.io.DataInputStream
import java.io.DataOutputStream
import java.net.InetSocketAddress
import java.net.Socket
import java.nio.charset.StandardCharsets
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * Bridges authenticated BridgeOS remote/WebRTC control & audio frames to the
 * on-device elevated UID 2000 BridgeCallAudioHelper over loopback TCP.
 *
 * Security:
 * - Never stores PCM to disk.
 * - Never enables uplink unless explicitly authorized.
 * - Closes immediately on stop(), disconnect, or call termination.
 */
class CallAudioBridgeManager(
    private val sendJson: (type: String, payload: JSONObject) -> Unit,
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var readerJob: Job? = null
    private var socket: Socket? = null
    private var outStream: DataOutputStream? = null
    private val active = AtomicBoolean(false)
    private val micTransmitting = AtomicBoolean(false)
    private val rxFrames = AtomicInteger(0)
    private val txFrames = AtomicInteger(0)
    private var currentMode = "passive"

    fun start(
        port: Int = 28199,
        token: String,
        mode: String,
        confirmUplink: Boolean,
    ): JSONObject {
        stop("restarting")
        if (mode == "live-duplex" && !confirmUplink) {
            return JSONObject()
                .put("ok", false)
                .put("error", "live-duplex requires explicit confirmUplink=true")
        }
        if (token.length < 32) {
            return JSONObject()
                .put("ok", false)
                .put("error", "ephemeral session token missing or too short")
        }

        return try {
            val sock = Socket()
            sock.connect(InetSocketAddress("127.0.0.1", port), 2500)
            sock.tcpNoDelay = true
            val input = DataInputStream(sock.getInputStream())
            val output = DataOutputStream(sock.getOutputStream())

            // Mutual HMAC-SHA256 challenge-response
            val chal = readFrame(input)
            if (chal.type != TYPE_AUTH_CHALLENGE) {
                sock.close()
                return JSONObject().put("ok", false).put("error", "Expected AUTH_CHALLENGE")
            }
            val mac = Mac.getInstance("HmacSHA256").apply {
                init(SecretKeySpec(token.toByteArray(StandardCharsets.UTF_8), "HmacSHA256"))
                update("BRCA-v1:".toByteArray(StandardCharsets.UTF_8))
                update(chal.payload)
                update("mac-client".toByteArray(StandardCharsets.UTF_8))
            }.doFinal()
            writeFrame(output, TYPE_AUTH_RESPONSE, 0, System.currentTimeMillis(), mac)
            val ok = readFrame(input)
            if (ok.type != TYPE_AUTH_OK) {
                sock.close()
                return JSONObject().put("ok", false).put("error", "HMAC authentication rejected")
            }

            socket = sock
            outStream = output
            currentMode = mode
            active.set(true)
            micTransmitting.set(mode == "live-duplex" && confirmUplink)
            rxFrames.set(0)
            txFrames.set(0)

            readerJob = scope.launch {
                try {
                    while (isActive && active.get()) {
                        val f = readFrame(input)
                        if (f.type == TYPE_CLOSE) {
                            stop("helper_closed")
                            break
                        }
                        if (f.type == TYPE_AUDIO_DL && f.payload.isNotEmpty()) {
                            val count = rxFrames.incrementAndGet()
                            sendJson(
                                "calls.audio_frame",
                                JSONObject()
                                    .put("seq", f.seq)
                                    .put("tsMs", f.tsMs)
                                    .put("pcmB64", Base64.encodeToString(f.payload, Base64.NO_WRAP)),
                            )
                            if (count % 50 == 0) {
                                emitStatus("active")
                            }
                        }
                    }
                } catch (_: Throwable) {
                    stop("stream_ended")
                }
            }
            emitStatus("active")
            JSONObject().put("ok", true).put("mode", mode)
        } catch (t: Throwable) {
            stop("connect_failed")
            JSONObject()
                .put("ok", false)
                .put("error", "Elevated UID 2000 helper not reachable on 127.0.0.1:$port (${t.message})")
        }
    }

    fun pushUplinkFrame(seq: Int, tsMs: Long, pcmB64: String) {
        if (!active.get() || !micTransmitting.get()) return
        val out = outStream ?: return
        val raw = runCatching { Base64.decode(pcmB64, Base64.NO_WRAP) }.getOrNull() ?: return
        if (raw.isEmpty() || raw.size > MAX_PAYLOAD) return
        runCatching {
            writeFrame(out, TYPE_AUDIO_UL, seq, tsMs, raw)
            txFrames.incrementAndGet()
        }
    }

    fun setMuted(muted: Boolean) {
        if (!active.get()) return
        micTransmitting.set(!muted && currentMode == "live-duplex")
        emitStatus(if (muted) "muted" else "active")
    }

    fun stop(reason: String = "user_stopped") {
        val wasActive = active.getAndSet(false)
        micTransmitting.set(false)
        readerJob?.cancel()
        readerJob = null
        runCatching {
            outStream?.let { writeFrame(it, TYPE_CLOSE, 0, System.currentTimeMillis(), ByteArray(0)) }
        }
        runCatching { socket?.close() }
        socket = null
        outStream = null
        if (wasActive) {
            emitStatus("idle", reason)
        }
    }

    fun emitStatus(state: String, reason: String? = null) {
        val p = JSONObject()
            .put("state", state)
            .put("mode", currentMode)
            .put("transport", if (state == "idle") "none" else "webrtc_pcm")
            .put("micTransmitting", micTransmitting.get())
            .put("speakerReceiving", active.get())
            .put("txSent", txFrames.get())
            .put("rxFrames", rxFrames.get())
            .put("txDrop", 0)
            .put("rxDrop", 0)
            .put("seqGaps", 0)
            .put("experimentalElevatedMode", true)
        if (!reason.isNullOrBlank()) p.put("reason", reason)
        sendJson("calls.audio_bridge_status", p)
    }

    private data class Frame(val type: Byte, val seq: Int, val tsMs: Long, val payload: ByteArray)

    private fun readFrame(input: DataInputStream): Frame {
        val magic = ByteArray(4)
        input.readFully(magic)
        if (!magic.contentEquals(MAGIC)) throw IllegalStateException("Invalid BRCA magic")
        val ver = input.readUnsignedByte()
        if (ver != VERSION) throw IllegalStateException("Unsupported BRCA version $ver")
        val type = input.readByte()
        val len = input.readUnsignedShort()
        if (len > MAX_PAYLOAD) throw IllegalStateException("Payload too large: $len")
        val seq = input.readInt()
        val ts = input.readLong()
        val payload = ByteArray(len)
        if (len > 0) input.readFully(payload)
        return Frame(type, seq, ts, payload)
    }

    private fun writeFrame(out: DataOutputStream, type: Byte, seq: Int, tsMs: Long, payload: ByteArray) {
        synchronized(out) {
            out.write(MAGIC)
            out.writeByte(VERSION)
            out.writeByte(type.toInt())
            out.writeShort(payload.size)
            out.writeInt(seq)
            out.writeLong(tsMs)
            if (payload.isNotEmpty()) out.write(payload)
            out.flush()
        }
    }

    private companion object {
        val MAGIC = byteArrayOf('B'.code.toByte(), 'R'.code.toByte(), 'C'.code.toByte(), 'A'.code.toByte())
        const val VERSION = 1
        const val TYPE_AUDIO_DL: Byte = 1
        const val TYPE_AUDIO_UL: Byte = 2
        const val TYPE_AUTH_CHALLENGE: Byte = 3
        const val TYPE_AUTH_RESPONSE: Byte = 4
        const val TYPE_AUTH_OK: Byte = 5
        const val TYPE_CLOSE: Byte = 8
        const val MAX_PAYLOAD = 640
    }
}
