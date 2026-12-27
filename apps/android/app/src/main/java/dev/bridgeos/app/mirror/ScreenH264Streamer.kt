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
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Hardware-accelerated H.264 (video/avc) MediaProjection screen streamer for authenticated
 * USB and local Wi-Fi WebSocket transports. Handles orientation/resolution changes cleanly.
 */
class ScreenH264Streamer(
    private val context: Context,
    private val onEncodedPacket: (ByteArray) -> Boolean,
    private val onStats: (width: Int, height: Int, fps: Int, bitrateBps: Int, encoderName: String) -> Unit,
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
    }

    private val running = AtomicBoolean(false)
    private var mediaProjection: MediaProjection? = null
    private var mediaCodec: MediaCodec? = null
    private var inputSurface: Surface? = null
    private var virtualDisplay: VirtualDisplay? = null
    private var drainThread: Thread? = null
    private var displayListener: DisplayManager.DisplayListener? = null
    private var callbackRegistered = false

    private var requestedMaxSize = 1080
    private var requestedFps = 30
    private var requestedBitRate = 6_000_000
    private var currentWidth = 720
    private var currentHeight = 1600
    private var currentDpi = 320
    private var cachedConfigPacket: ByteArray? = null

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
        maxSize: Int = 1080,
        fps: Int = 30,
        bitRateBps: Int = 6_000_000,
    ) {
        stopInternal(notify = false)
        mediaProjection = projection
        requestedMaxSize = maxSize.coerceIn(480, 1920)
        requestedFps = fps.coerceIn(15, 60)
        requestedBitRate = bitRateBps.coerceIn(1_000_000, 16_000_000)

        if (!callbackRegistered) {
            projection.registerCallback(projectionCallback, mainHandler)
            callbackRegistered = true
        }

        registerDisplayRotationListener()
        running.set(true)
        BridgeAccessibilityService.remoteSessionAuthorized = true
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
        val cfg = cachedConfigPacket ?: return
        if (running.get()) {
            onEncodedPacket(cfg)
            requestKeyFrame()
        }
    }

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
            setInteger(MediaFormat.KEY_BIT_RATE, requestedBitRate)
            setInteger(MediaFormat.KEY_FRAME_RATE, requestedFps)
            setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1)
            setInteger(
                MediaFormat.KEY_BITRATE_MODE,
                MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_VBR,
            )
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
        Log.i(TAG, "Started H.264 encoder=$encoderName ${w}x${h}@${requestedFps}fps bitrate=$requestedBitRate")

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
        var statFrames = 0
        var statBytes = 0L

        while (running.get() && mediaCodec === codec) {
            val outIdx = try {
                codec.dequeueOutputBuffer(info, 20_000L)
            } catch (_: Exception) {
                break
            }
            if (outIdx < 0) {
                val now = System.currentTimeMillis()
                if (now - statWindowStart >= 1000L) {
                    val elapsedSec = ((now - statWindowStart).coerceAtLeast(1L)) / 1000.0
                    val measuredFps = (statFrames / elapsedSec).toInt()
                    val measuredBitrate = ((statBytes * 8) / elapsedSec).toInt()
                    onStats(width, height, measuredFps, measuredBitrate, encoderName)
                    statWindowStart = now
                    statFrames = 0
                    statBytes = 0L
                }
                continue
            }

            try {
                val buf = codec.getOutputBuffer(outIdx)
                if (buf != null && info.size > 0) {
                    buf.position(info.offset)
                    buf.limit(info.offset + info.size)
                    val nalBytes = ByteArray(info.size)
                    buf.get(nalBytes)

                    val isConfig = (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0
                    val isKey = (info.flags and MediaCodec.BUFFER_FLAG_KEY_FRAME) != 0
                    var packetFlags = 0
                    if (isConfig) packetFlags = packetFlags or FLAG_CODEC_CONFIG
                    if (isKey) packetFlags = packetFlags or FLAG_KEY_FRAME

                    val packet = buildPacket(
                        flags = packetFlags,
                        ptsUs = info.presentationTimeUs,
                        width = width,
                        height = height,
                        payload = nalBytes,
                    )
                    if (isConfig) {
                        cachedConfigPacket = packet
                    }
                    if (!onEncodedPacket(packet)) {
                        Log.w(TAG, "Outbound transport rejected video frame; stopping capture")
                        mainHandler.post { stop("Transport closed during mirroring") }
                        break
                    }
                    if (!isConfig) {
                        statFrames++
                        statBytes += nalBytes.size
                    }
                }
            } finally {
                try {
                    codec.releaseOutputBuffer(outIdx, false)
                } catch (_: Exception) {
                }
            }

            val now = System.currentTimeMillis()
            if (now - statWindowStart >= 1000L) {
                val elapsedSec = ((now - statWindowStart).coerceAtLeast(1L)) / 1000.0
                val measuredFps = (statFrames / elapsedSec).toInt()
                val measuredBitrate = ((statBytes * 8) / elapsedSec).toInt()
                onStats(width, height, measuredFps, measuredBitrate, encoderName)
                statWindowStart = now
                statFrames = 0
                statBytes = 0L
            }
        }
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

    private fun computeAlignedDisplaySize(maxSize: Int): Triple<Int, Int, Int> {
        val dm = DisplayMetrics()
        val wm = context.getSystemService(Context.WINDOW_SERVICE) as WindowManager
        @Suppress("DEPRECATION")
        wm.defaultDisplay.getRealMetrics(dm)

        val rawW = dm.widthPixels.coerceAtLeast(480)
        val rawH = dm.heightPixels.coerceAtLeast(480)
        val dpi = dm.densityDpi.coerceIn(160, 640)
        val longEdge = maxOf(rawW, rawH)
        val scale = if (longEdge > maxSize) maxSize.toDouble() / longEdge.toDouble() else 1.0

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
            drainThread?.join(300)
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
        BridgeAccessibilityService.remoteSessionAuthorized = false
        unregisterDisplayRotationListener()
        releaseEncoderOnly()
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
