package dev.bridgeos.app.mirror

import android.content.Context
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.media.projection.MediaProjection
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.DisplayMetrics
import android.util.Log
import android.view.Surface
import android.view.WindowManager
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.ArrayDeque
import java.util.concurrent.atomic.AtomicBoolean

data class H264PipelineStats(
    val width: Int,
    val height: Int,
    val captureFps: Int,
    val encoderFps: Int,
    val sentFps: Int,
    val droppedFrames: Int,
    val bitrateBps: Int,
    val encoderName: String,
    val queueDepth: Int,
)

/**
 * Hardware-accelerated H.264 (video/avc) MediaProjection screen streamer for authenticated
 * USB and local Wi-Fi WebSocket transports.
 * - Caps short edge (720p = 720x1600, 1080p = 1080x2400) aligned to 16px for MediaTek AVC.
 * - Makes every keyframe self-contained (prepends SPS+PPS) so decoders never black-screen.
 * - Uses a bounded 2-slot conflated sender queue so USB socket backpressure drops stale delta frames
 *   without stalling MediaCodec or starving control/input traffic.
 */
class ScreenH264Streamer(
    private val context: Context,
    private val onEncodedPacket: (ByteArray) -> Boolean,
    private val onStats: (H264PipelineStats) -> Unit,
    private val onStopped: (reason: String) -> Unit,
) {
    companion object {
        private const val TAG = "ScreenH264Streamer"
        private const val MAGIC_0: Byte = 0x42 // 'B'
        private const val MAGIC_1: Byte = 0x52 // 'R'
        private const val STREAM_VERSION: Byte = 0x01
        const val FLAG_CODEC_CONFIG: Int = 0x01
        const val FLAG_KEY_FRAME: Int = 0x02
        private const val HEADER_BYTES = 16
        private const val MAX_QUEUE_DEPTH = 2
    }

    private data class QueuedPacket(
        val bytes: ByteArray,
        val isEssential: Boolean, // SPS/PPS config or IDR keyframe
    )

    private val running = AtomicBoolean(false)
    private var mediaProjection: MediaProjection? = null
    private var mediaCodec: MediaCodec? = null
    private var inputSurface: Surface? = null
    private var virtualDisplay: VirtualDisplay? = null
    private var drainThread: Thread? = null
    private var senderThread: Thread? = null
    private var displayListener: DisplayManager.DisplayListener? = null
    private var callbackRegistered = false

    private val queueLock = Object()
    private val sendQueue = ArrayDeque<QueuedPacket>(4)

    private var requestedMaxSize = 720
    private var requestedFps = 30
    private var targetBitRate = 4_000_000
    private var activeBitRate = 4_000_000
    private var currentWidth = 720
    private var currentHeight = 1600
    private var currentDpi = 320

    @Volatile
    private var cachedConfigNalBytes: ByteArray? = null

    @Volatile
    private var cachedConfigPacket: ByteArray? = null

    @Volatile
    private var statsSentFrames = 0

    @Volatile
    private var statsDroppedFrames = 0

    private val mainHandler = Handler(Looper.getMainLooper())
    private val displayManager by lazy {
        context.getSystemService(Context.DISPLAY_SERVICE) as DisplayManager
    }

    private val projectionCallback = object : MediaProjection.Callback() {
        override fun onStop() {
            Log.i(TAG, "MediaProjection system callback onStop")
            stop("MediaProjection ended by Android system or user")
        }
    }

    fun isRunning(): Boolean = running.get()

    @Synchronized
    fun start(
        projection: MediaProjection,
        maxSize: Int = 720,
        fps: Int = 30,
        bitRateBps: Int = 4_000_000,
    ) {
        stopInternal(notify = false)
        mediaProjection = projection
        requestedMaxSize = maxSize.coerceIn(480, 1920)
        requestedFps = fps.coerceIn(15, 60)
        targetBitRate = bitRateBps.coerceIn(1_000_000, 16_000_000)
        activeBitRate = targetBitRate

        if (!callbackRegistered) {
            projection.registerCallback(projectionCallback, mainHandler)
            callbackRegistered = true
        }

        registerDisplayRotationListener()
        running.set(true)
        BridgeAccessibilityService.remoteSessionAuthorized = true
        startSenderThread()
        startEncoderPipeline()
    }

    @Synchronized
    fun stop(reason: String = "Stopped by user") {
        val wasRunning = running.get()
        stopInternal(notify = true, reason = if (wasRunning) reason else null)
    }

    fun requestKeyFrame() {
        val codec = mediaCodec ?: return
        if (!running.get()) return
        try {
            val b = Bundle().apply {
                putInt(MediaCodec.PARAMETER_KEY_REQUEST_SYNC_FRAME, 0)
            }
            codec.setParameters(b)
        } catch (e: Exception) {
            Log.w(TAG, "requestKeyFrame failed: ${e.message}")
        }
    }

    fun resendCodecConfig() {
        if (!running.get()) return
        cachedConfigPacket?.let { enqueuePacket(it, isEssential = true) }
        requestKeyFrame()
    }

    private fun startSenderThread() {
        synchronized(queueLock) {
            sendQueue.clear()
        }
        senderThread = Thread(
            {
                while (running.get()) {
                    val item: QueuedPacket? = synchronized(queueLock) {
                        while (running.get() && sendQueue.isEmpty()) {
                            try {
                                queueLock.wait(250L)
                            } catch (_: InterruptedException) {
                                break
                            }
                        }
                        if (sendQueue.isNotEmpty()) sendQueue.removeFirst() else null
                    }
                    if (item == null) continue
                    val ok = onEncodedPacket(item.bytes)
                    if (!ok) {
                        Log.w(TAG, "Outbound transport rejected video frame; stopping capture")
                        mainHandler.post { stop("Transport closed during mirroring") }
                        break
                    }
                    statsSentFrames++
                }
            },
            "BridgeH264Sender",
        ).apply { start() }
    }

    private fun enqueuePacket(packet: ByteArray, isEssential: Boolean) {
        synchronized(queueLock) {
            if (!running.get()) return
            if (sendQueue.size >= MAX_QUEUE_DEPTH) {
                // Evict oldest non-essential delta frame first
                val iter = sendQueue.iterator()
                var evicted = false
                while (iter.hasNext()) {
                    if (!iter.next().isEssential) {
                        iter.remove()
                        evicted = true
                        statsDroppedFrames++
                        break
                    }
                }
                if (!evicted) {
                    if (!isEssential) {
                        statsDroppedFrames++
                        return
                    }
                    // Even if full of keyframes, keep bounded by dropping oldest
                    sendQueue.removeFirst()
                    statsDroppedFrames++
                }
            }
            sendQueue.addLast(QueuedPacket(packet, isEssential))
            queueLock.notifyAll()
        }
    }

    private fun currentQueueDepth(): Int = synchronized(queueLock) { sendQueue.size }

    private fun startEncoderPipeline() {
        val (w, h, dpi) = computeAlignedDisplaySize(requestedMaxSize)
        currentWidth = w
        currentHeight = h
        currentDpi = dpi

        val format = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, w, h).apply {
            setInteger(
                MediaFormat.KEY_COLOR_FORMAT,
                MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface,
            )
            setInteger(MediaFormat.KEY_BIT_RATE, activeBitRate)
            setInteger(MediaFormat.KEY_FRAME_RATE, requestedFps)
            setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1)
            setInteger(
                MediaFormat.KEY_BITRATE_MODE,
                MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_VBR,
            )
            // Keep outputting frames on static screens & trigger immediate keyframe on start
            setLong(MediaFormat.KEY_REPEAT_PREVIOUS_FRAME_AFTER, 100_000L)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                setInteger(MediaFormat.KEY_PRIORITY, 0) // real-time
                setInteger(MediaFormat.KEY_OPERATING_RATE, requestedFps)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                setInteger(MediaFormat.KEY_MAX_B_FRAMES, 0) // zero B-frame reordering delay
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                setInteger(MediaFormat.KEY_LATENCY, 0)
            }
        }

        val codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC)
        codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
        val surface = codec.createInputSurface()
        val projection = mediaProjection ?: run {
            surface.release()
            codec.release()
            return
        }

        val vd = projection.createVirtualDisplay(
            "BridgeOS-Mirror",
            w,
            h,
            dpi,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
            surface,
            null,
            mainHandler,
        )

        mediaCodec = codec
        inputSurface = surface
        virtualDisplay = vd
        codec.start()

        val encoderName = try {
            codec.codecInfo.name
        } catch (_: Exception) {
            "hardware-avc"
        }
        Log.i(TAG, "Started H.264 encoder=$encoderName ${w}x${h}@${requestedFps}fps bitrate=$activeBitRate")

        drainThread = Thread(
            {
                drainCodecLoop(codec, w, h, encoderName)
            },
            "BridgeH264Drain",
        ).apply { start() }
    }

    private fun drainCodecLoop(
        codec: MediaCodec,
        width: Int,
        height: Int,
        encoderName: String,
    ) {
        val info = MediaCodec.BufferInfo()
        var statWindowStart = System.currentTimeMillis()
        var statEncodedFrames = 0
        var statBytes = 0L
        var consecutiveHighDropWindows = 0
        var consecutiveCleanWindows = 0
        statsSentFrames = 0
        statsDroppedFrames = 0

        while (running.get() && mediaCodec === codec) {
            val outIdx = try {
                codec.dequeueOutputBuffer(info, 25_000L)
            } catch (_: Exception) {
                break
            }

            if (outIdx >= 0) {
                try {
                    val buf = codec.getOutputBuffer(outIdx)
                    if (buf != null && info.size > 0) {
                        buf.position(info.offset)
                        buf.limit(info.offset + info.size)
                        val nalBytes = ByteArray(info.size)
                        buf.get(nalBytes)

                        val isConfig = (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0
                        val isKey = (info.flags and MediaCodec.BUFFER_FLAG_KEY_FRAME) != 0

                        if (isConfig) {
                            cachedConfigNalBytes = nalBytes
                            val cfgPkt = buildPacket(
                                flags = FLAG_CODEC_CONFIG,
                                ptsUs = info.presentationTimeUs,
                                width = width,
                                height = height,
                                payload = nalBytes,
                            )
                            cachedConfigPacket = cfgPkt
                            enqueuePacket(cfgPkt, isEssential = true)
                        } else {
                            // Make every keyframe self-contained (SPS+PPS + IDR) to eliminate black screens
                            var finalPayload = nalBytes
                            var packetFlags = if (isKey) FLAG_KEY_FRAME else 0
                            if (isKey) {
                                val cfg = cachedConfigNalBytes
                                if (cfg != null && !startsWithSps(nalBytes)) {
                                    finalPayload = ByteArray(cfg.size + nalBytes.size)
                                    System.arraycopy(cfg, 0, finalPayload, 0, cfg.size)
                                    System.arraycopy(nalBytes, 0, finalPayload, cfg.size, nalBytes.size)
                                    packetFlags = FLAG_CODEC_CONFIG or FLAG_KEY_FRAME
                                }
                            }
                            val packet = buildPacket(
                                flags = packetFlags,
                                ptsUs = info.presentationTimeUs,
                                width = width,
                                height = height,
                                payload = finalPayload,
                            )
                            enqueuePacket(packet, isEssential = isKey)
                            statEncodedFrames++
                            statBytes += finalPayload.size
                        }
                    }
                } finally {
                    try {
                        codec.releaseOutputBuffer(outIdx, false)
                    } catch (_: Exception) {
                    }
                }
            }

            val now = System.currentTimeMillis()
            if (now - statWindowStart >= 1000L) {
                val elapsedSec = ((now - statWindowStart).coerceAtLeast(1L)) / 1000.0
                val encodedFps = (statEncodedFrames / elapsedSec).toInt()
                val sentFps = (statsSentFrames / elapsedSec).toInt()
                val measuredBitrate = ((statBytes * 8) / elapsedSec).toInt()
                val drops = statsDroppedFrames

                // Adaptive bitrate control under sustained transport backpressure
                if (drops >= 3) {
                    consecutiveHighDropWindows++
                    consecutiveCleanWindows = 0
                    if (consecutiveHighDropWindows >= 2 && activeBitRate > 1_500_000) {
                        val nextBr = ((activeBitRate * 3) / 4).coerceAtLeast(1_500_000)
                        applyDynamicBitrate(codec, nextBr)
                        consecutiveHighDropWindows = 0
                    }
                } else if (drops == 0 && encodedFps > 0) {
                    consecutiveHighDropWindows = 0
                    consecutiveCleanWindows++
                    if (consecutiveCleanWindows >= 5 && activeBitRate < targetBitRate) {
                        val nextBr = ((activeBitRate * 5) / 4).coerceAtMost(targetBitRate)
                        applyDynamicBitrate(codec, nextBr)
                        consecutiveCleanWindows = 0
                    }
                }

                onStats(
                    H264PipelineStats(
                        width = width,
                        height = height,
                        captureFps = encodedFps,
                        encoderFps = encodedFps,
                        sentFps = sentFps,
                        droppedFrames = drops,
                        bitrateBps = measuredBitrate,
                        encoderName = encoderName,
                        queueDepth = currentQueueDepth(),
                    ),
                )
                statWindowStart = now
                statEncodedFrames = 0
                statBytes = 0L
                statsSentFrames = 0
                statsDroppedFrames = 0
            }
        }
    }

    private fun applyDynamicBitrate(codec: MediaCodec, nextBitRate: Int) {
        if (nextBitRate == activeBitRate) return
        activeBitRate = nextBitRate
        try {
            val params = Bundle().apply {
                putInt(MediaCodec.PARAMETER_KEY_VIDEO_BITRATE, nextBitRate)
            }
            codec.setParameters(params)
            Log.i(TAG, "Adaptive bitrate adjusted to ${nextBitRate / 1000} kbps")
        } catch (_: Exception) {
        }
    }

    private fun startsWithSps(buf: ByteArray): Boolean {
        if (buf.size < 5) return false
        val offset = when {
            buf[0] == 0.toByte() && buf[1] == 0.toByte() && buf[2] == 0.toByte() && buf[3] == 1.toByte() -> 4
            buf[0] == 0.toByte() && buf[1] == 0.toByte() && buf[2] == 1.toByte() -> 3
            else -> return false
        }
        return (buf[offset].toInt() and 0x1f) == 7
    }

    private fun buildPacket(
        flags: Int,
        ptsUs: Long,
        width: Int,
        height: Int,
        payload: ByteArray,
    ): ByteArray {
        val out = ByteArray(HEADER_BYTES + payload.size)
        val bb = ByteBuffer.wrap(out).order(ByteOrder.BIG_ENDIAN)
        bb.put(MAGIC_0)
        bb.put(MAGIC_1)
        bb.put(STREAM_VERSION)
        bb.put(flags.toByte())
        bb.putLong(ptsUs)
        bb.putShort(width.coerceIn(1, 65535).toShort())
        bb.putShort(height.coerceIn(1, 65535).toShort())
        System.arraycopy(payload, 0, out, HEADER_BYTES, payload.size)
        return out
    }

    /**
     * Scales using the SHORT edge (so 720 = 720x1600, 1080 = 1080x2400 on Redmi 10 Prime),
     * swaps cleanly in landscape (1600x720), and aligns both axes to 16px for hardware AVC.
     */
    private fun computeAlignedDisplaySize(shortEdgeCap: Int): Triple<Int, Int, Int> {
        val dm = DisplayMetrics()
        val wm = context.getSystemService(Context.WINDOW_SERVICE) as WindowManager
        @Suppress("DEPRECATION")
        wm.defaultDisplay.getRealMetrics(dm)

        val rawW = dm.widthPixels.coerceAtLeast(480)
        val rawH = dm.heightPixels.coerceAtLeast(480)
        val dpi = dm.densityDpi.coerceIn(160, 640)
        val shortEdge = minOf(rawW, rawH)
        val scale = if (shortEdge > shortEdgeCap) shortEdgeCap.toDouble() / shortEdge.toDouble() else 1.0

        val scaledW = ((rawW * scale).toInt() / 16) * 16
        val scaledH = ((rawH * scale).toInt() / 16) * 16
        return Triple(scaledW.coerceAtLeast(320), scaledH.coerceAtLeast(320), dpi)
    }

    private fun registerDisplayRotationListener() {
        unregisterDisplayRotationListener()
        val listener = object : DisplayManager.DisplayListener {
            override fun onDisplayAdded(displayId: Int) {}
            override fun onDisplayRemoved(displayId: Int) {}
            override fun onDisplayChanged(displayId: Int) {
                if (!running.get()) return
                val (newW, newH, _) = computeAlignedDisplaySize(requestedMaxSize)
                if (newW != currentWidth || newH != currentHeight) {
                    Log.i(TAG, "Display rotated/resized: ${currentWidth}x$currentHeight -> ${newW}x$newH")
                    reconfigurePipeline()
                }
            }
        }
        displayListener = listener
        displayManager.registerDisplayListener(listener, mainHandler)
    }

    private fun unregisterDisplayRotationListener() {
        displayListener?.let {
            try {
                displayManager.unregisterDisplayListener(it)
            } catch (_: Exception) {
            }
        }
        displayListener = null
    }

    @Synchronized
    private fun reconfigurePipeline() {
        if (!running.get()) return
        releaseEncoderOnly()
        startEncoderPipeline()
    }

    private fun releaseEncoderOnly() {
        val oldCodec = mediaCodec
        mediaCodec = null
        try {
            oldCodec?.signalEndOfInputStream()
        } catch (_: Exception) {
        }
        try {
            drainThread?.join(350)
        } catch (_: Exception) {
        }
        drainThread = null
        try {
            virtualDisplay?.release()
        } catch (_: Exception) {
        }
        virtualDisplay = null
        try {
            oldCodec?.stop()
        } catch (_: Exception) {
        }
        try {
            oldCodec?.release()
        } catch (_: Exception) {
        }
        try {
            inputSurface?.release()
        } catch (_: Exception) {
        }
        inputSurface = null
    }

    private fun stopInternal(notify: Boolean, reason: String? = null) {
        running.set(false)
        synchronized(queueLock) {
            sendQueue.clear()
            queueLock.notifyAll()
        }
        try {
            senderThread?.join(350)
        } catch (_: Exception) {
        }
        senderThread = null
        BridgeAccessibilityService.remoteSessionAuthorized = false
        unregisterDisplayRotationListener()
        releaseEncoderOnly()
        cachedConfigNalBytes = null
        cachedConfigPacket = null
        mediaProjection?.let { proj ->
            if (callbackRegistered) {
                try {
                    proj.unregisterCallback(projectionCallback)
                } catch (_: Exception) {
                }
                callbackRegistered = false
            }
            try {
                proj.stop()
            } catch (_: Exception) {
            }
        }
        mediaProjection = null
        if (notify && reason != null) {
            onStopped(reason)
        }
    }
}
