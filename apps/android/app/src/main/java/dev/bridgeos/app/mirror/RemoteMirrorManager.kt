package dev.bridgeos.app.mirror

import android.content.Context
import android.content.Intent
import android.hardware.display.DisplayManager
import android.media.projection.MediaProjection
import android.os.Handler
import android.os.Looper
import android.util.DisplayMetrics
import android.view.WindowManager
import org.json.JSONArray
import org.json.JSONObject
import org.webrtc.AudioSource
import org.webrtc.AudioTrack
import org.webrtc.DataChannel
import org.webrtc.DefaultVideoDecoderFactory
import org.webrtc.DefaultVideoEncoderFactory
import org.webrtc.EglBase
import org.webrtc.IceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.MediaStream
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.RtpReceiver
import org.webrtc.ScreenCapturerAndroid
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import org.webrtc.SurfaceTextureHelper
import org.webrtc.VideoSource
import org.webrtc.VideoTrack
import org.webrtc.audio.JavaAudioDeviceModule
import java.nio.ByteBuffer
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicBoolean

data class CustomTurnConfig(
    val urls: String = "",
    val username: String = "",
    val credential: String = "",
) {
    fun isConfigured(): Boolean = urls.isNotBlank()
}

private data class FragmentBucket(
    val total: Int,
    val createdAt: Long = System.currentTimeMillis(),
    val parts: MutableMap<Int, String> = ConcurrentHashMap(),
)

class RemoteMirrorManager(
    private val context: Context,
    private val onSignalOutbound: (kind: String, payload: JSONObject) -> Unit,
    private val onDataChannelMessage: (String) -> Unit,
    private val onMirrorStateChanged: (running: Boolean, note: String) -> Unit,
    private val onDataChannelStateChanged: (open: Boolean, mode: String, detail: String?) -> Unit = { _, _, _ -> },
) {
    companion object {
        // Keep well below SCTP maxMessageSize across WKWebView / Chromium / Android stacks
        private const val DC_SAFE_TEXT_BYTES = 56 * 1024
        private const val DC_HIGH_WATER_BYTES = 524_288L
    }

    private val eglBase: EglBase by lazy { EglBase.create() }
    private var factory: PeerConnectionFactory? = null
    private var peerConnection: PeerConnection? = null
    @Volatile
    private var dataChannel: DataChannel? = null
    @Volatile
    private var hasRemoteDesc: Boolean = false
    private val pendingRemoteCandidates = CopyOnWriteArrayList<IceCandidate>()
    private val incomingFragments = ConcurrentHashMap<String, FragmentBucket>()
    private val sendLock = Any()

    private var screenCapturer: ScreenCapturerAndroid? = null
    private var videoSource: VideoSource? = null
    private var videoTrack: VideoTrack? = null
    private var surfaceHelper: SurfaceTextureHelper? = null

    private var voipAudioSource: AudioSource? = null
    private var voipAudioTrack: AudioTrack? = null
    private val voipActive = AtomicBoolean(false)

    private var currentMaxSize: Int = 720
    private var currentFps: Int = 30
    private var currentW: Int = 720
    private var currentH: Int = 1600
    @Volatile
    private var lastTurnConfigured: Boolean = false
    @Volatile
    private var lastMode: String = "webrtc_direct"

    private val mainHandler = Handler(Looper.getMainLooper())
    private var displayListener: DisplayManager.DisplayListener? = null
    private val displayManager by lazy {
        context.getSystemService(Context.DISPLAY_SERVICE) as DisplayManager
    }

    fun isDataChannelOpen(): Boolean = dataChannel?.state() == DataChannel.State.OPEN

    fun currentTransportMode(): String = lastMode

    fun isTurnConfigured(): Boolean = lastTurnConfigured

    fun isVoipActive(): Boolean = voipActive.get()

    fun ensureFactory() {
        if (factory != null) return
        PeerConnectionFactory.initialize(
            PeerConnectionFactory.InitializationOptions.builder(context.applicationContext)
                .createInitializationOptions(),
        )
        val audioModule = JavaAudioDeviceModule.builder(context.applicationContext)
            .setUseHardwareAcousticEchoCanceler(true)
            .setUseHardwareNoiseSuppressor(true)
            .createAudioDeviceModule()
        factory = PeerConnectionFactory.builder()
            .setAudioDeviceModule(audioModule)
            .setVideoEncoderFactory(DefaultVideoEncoderFactory(eglBase.eglBaseContext, true, true))
            .setVideoDecoderFactory(DefaultVideoDecoderFactory(eglBase.eglBaseContext))
            .createPeerConnectionFactory()
        audioModule.release()
    }

    fun startPeerConnection(
        iceConfigJson: JSONObject?,
        customTurn: CustomTurnConfig? = null,
    ) {
        ensureFactory()
        val iceServers = mutableListOf<PeerConnection.IceServer>()
        var turnReady = false

        val arr: JSONArray? = iceConfigJson?.optJSONArray("iceServers")
        if (arr != null) {
            for (i in 0 until arr.length()) {
                val entry = arr.optJSONObject(i) ?: continue
                val urlsArr = entry.optJSONArray("urls") ?: continue
                val urls = (0 until urlsArr.length()).mapNotNull {
                    urlsArr.optString(it).trim().takeIf { u -> u.isNotEmpty() }
                }
                if (urls.isEmpty()) continue
                val builder = PeerConnection.IceServer.builder(urls)
                val user = entry.optString("username", "")
                val cred = entry.optString("credential", "")
                if (user.isNotEmpty() && cred.isNotEmpty()) {
                    builder.setUsername(user).setPassword(cred)
                }
                if (urls.any { it.startsWith("turn:") || it.startsWith("turns:") }) {
                    turnReady = true
                }
                iceServers.add(builder.createIceServer())
            }
        }

        if (customTurn != null && customTurn.urls.isNotBlank()) {
            val urls = customTurn.urls.split(",", "\n")
                .map { it.trim() }
                .filter { it.isNotEmpty() }
            if (urls.isNotEmpty()) {
                val b = PeerConnection.IceServer.builder(urls)
                if (customTurn.username.isNotBlank()) b.setUsername(customTurn.username)
                if (customTurn.credential.isNotBlank()) b.setPassword(customTurn.credential)
                iceServers.add(b.createIceServer())
                if (urls.any { it.startsWith("turn:") || it.startsWith("turns:") }) {
                    turnReady = true
                }
            }
        }

        if (iceServers.isEmpty()) {
            iceServers.add(
                PeerConnection.IceServer.builder(
                    listOf(
                        "stun:stun.cloudflare.com:3478",
                        "stun:stun.l.google.com:19302",
                        "stun:stun1.l.google.com:19302",
                    ),
                ).createIceServer(),
            )
        }
        lastTurnConfigured = turnReady

        val rtcConfig = PeerConnection.RTCConfiguration(iceServers).apply {
            sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
            tcpCandidatePolicy = PeerConnection.TcpCandidatePolicy.ENABLED
            continualGatheringPolicy = PeerConnection.ContinualGatheringPolicy.GATHER_CONTINUALLY
            bundlePolicy = PeerConnection.BundlePolicy.MAXBUNDLE
            rtcpMuxPolicy = PeerConnection.RtcpMuxPolicy.REQUIRE
            iceCandidatePoolSize = 2
        }

        hasRemoteDesc = false
        pendingRemoteCandidates.clear()
        incomingFragments.clear()
        dataChannel?.close()
        dataChannel = null
        peerConnection?.close()

        peerConnection = factory?.createPeerConnection(
            rtcConfig,
            object : PeerConnection.Observer {
                override fun onIceCandidate(candidate: IceCandidate?) {
                    candidate ?: return
                    onSignalOutbound(
                        "rtc.ice_candidate",
                        JSONObject().apply {
                            put(
                                "candidate",
                                JSONObject().apply {
                                    put("candidate", candidate.sdp)
                                    put("sdpMid", candidate.sdpMid)
                                    put("sdpMLineIndex", candidate.sdpMLineIndex)
                                },
                            )
                        },
                    )
                }

                override fun onDataChannel(dc: DataChannel?) {
                    dc ?: return
                    dataChannel = dc
                    wireDataChannel(dc)
                }

                override fun onIceConnectionChange(state: PeerConnection.IceConnectionState?) {
                    when (state) {
                        PeerConnection.IceConnectionState.CONNECTED,
                        PeerConnection.IceConnectionState.COMPLETED -> {
                            refreshCandidateMode()
                            if (isDataChannelOpen()) {
                                onDataChannelStateChanged(true, lastMode, null)
                            }
                        }
                        PeerConnection.IceConnectionState.DISCONNECTED -> {
                            onDataChannelStateChanged(
                                isDataChannelOpen(),
                                lastMode,
                                "ICE interrupted (network switch?) — requesting ICE restart...",
                            )
                            requestIceRestart()
                        }
                        PeerConnection.IceConnectionState.FAILED -> {
                            val msg = if (lastTurnConfigured) {
                                "WebRTC ICE failed even with TURN configured — check TURN reachability or credentials."
                            } else {
                                "Direct P2P WebRTC failed (both networks use Symmetric NAT or UDP is blocked). Add a free self-hosted coturn or custom TURN server in Settings."
                            }
                            onDataChannelStateChanged(false, lastMode, msg)
                            onMirrorStateChanged(false, msg)
                        }
                        else -> {}
                    }
                }

                override fun onSignalingChange(p0: PeerConnection.SignalingState?) {}
                override fun onIceConnectionReceivingChange(p0: Boolean) {}
                override fun onIceGatheringChange(p0: PeerConnection.IceGatheringState?) {}
                override fun onIceCandidatesRemoved(p0: Array<out IceCandidate>?) {}
                override fun onAddStream(p0: MediaStream?) {}
                override fun onRemoveStream(p0: MediaStream?) {}
                override fun onRenegotiationNeeded() {
                    val pc = peerConnection ?: return
                    if (pc.signalingState() != PeerConnection.SignalingState.STABLE) {
                        onSignalOutbound("rtc.renegotiate", JSONObject())
                        return
                    }
                    pc.createOffer(
                        object : SdpObserver {
                            override fun onCreateSuccess(offer: SessionDescription?) {
                                offer ?: return
                                pc.setLocalDescription(simpleSdpObserver {}, offer)
                                onSignalOutbound(
                                    "rtc.offer",
                                    JSONObject().apply { put("sdp", offer.description) },
                                )
                            }
                            override fun onSetSuccess() {}
                            override fun onCreateFailure(err: String?) {}
                            override fun onSetFailure(err: String?) {}
                        },
                        MediaConstraints(),
                    )
                }
                override fun onAddTrack(p0: RtpReceiver?, p1: Array<out MediaStream>?) {}
            },
        )
    }

    fun hasActivePeerConnection(): Boolean = peerConnection != null

    fun requestIceRestart() {
        val pc = peerConnection ?: return
        try {
            pc.restartIce()
        } catch (_: Exception) {
        }
        onSignalOutbound("rtc.ice_restart", JSONObject())
    }

    fun handleRemoteOffer(sdp: String) {
        if (peerConnection == null) {
            startPeerConnection(null)
        }
        val pc = peerConnection ?: return
        if (sdp.isBlank()) return
        val doSetRemote = {
            pc.setRemoteDescription(
                simpleSdpObserver {
                    hasRemoteDesc = true
                    flushPendingCandidates()
                    pc.createAnswer(
                        object : SdpObserver {
                            override fun onCreateSuccess(answer: SessionDescription?) {
                                answer ?: return
                                pc.setLocalDescription(simpleSdpObserver {}, answer)
                                onSignalOutbound(
                                    "rtc.answer",
                                    JSONObject().apply { put("sdp", answer.description) },
                                )
                            }

                            override fun onSetSuccess() {}
                            override fun onCreateFailure(err: String?) {}
                            override fun onSetFailure(err: String?) {}
                        },
                        MediaConstraints(),
                    )
                },
                SessionDescription(SessionDescription.Type.OFFER, sdp),
            )
        }
        if (pc.signalingState() == PeerConnection.SignalingState.HAVE_LOCAL_OFFER) {
            // Polite rollback prevents SDP glare during simultaneous Wi-Fi/LTE renegotiation
            pc.setLocalDescription(
                simpleSdpObserver { doSetRemote() },
                SessionDescription(SessionDescription.Type.ROLLBACK, ""),
            )
        } else {
            doSetRemote()
        }
    }

    fun handleRemoteAnswer(sdp: String) {
        val pc = peerConnection ?: return
        if (sdp.isBlank()) return
        if (pc.signalingState() == PeerConnection.SignalingState.HAVE_LOCAL_OFFER) {
            pc.setRemoteDescription(
                simpleSdpObserver {
                    hasRemoteDesc = true
                    flushPendingCandidates()
                },
                SessionDescription(SessionDescription.Type.ANSWER, sdp),
            )
        }
    }

    fun addRemoteIceCandidate(candidateObj: JSONObject) {
        val sdp = candidateObj.optString("candidate", "")
        val sdpMid = candidateObj.optString("sdpMid", "0")
        val idx = candidateObj.optInt("sdpMLineIndex", 0)
        if (sdp.isEmpty()) return
        val cand = IceCandidate(sdpMid, idx, sdp)
        if (!hasRemoteDesc) {
            pendingRemoteCandidates.add(cand)
            return
        }
        peerConnection?.addIceCandidate(cand)
    }

    private fun flushPendingCandidates() {
        val pc = peerConnection ?: return
        val snapshot = pendingRemoteCandidates.toList()
        pendingRemoteCandidates.clear()
        for (c in snapshot) {
            pc.addIceCandidate(c)
        }
    }

    private fun refreshCandidateMode() {
        val pc = peerConnection ?: return
        pc.getStats { report ->
            var mode = "webrtc_direct"
            for (stats in report.statsMap.values) {
                if (stats.type == "candidate-pair" && stats.members["nominated"] == true) {
                    val remoteId = stats.members["remoteCandidateId"] as? String
                    val remote = remoteId?.let { report.statsMap[it] }
                    if (remote?.members["candidateType"] == "relay") {
                        mode = "webrtc_turn"
                        break
                    }
                }
            }
            lastMode = mode
        }
    }

    fun startScreenCapture(
        projectionPermissionData: Intent,
        maxSize: Int = 720,
        fps: Int = 30,
        bitRateBps: Int = 4_000_000,
    ) {
        ensureFactory()
        val f = factory ?: return
        val pc = peerConnection ?: return
        stopScreenCapture()

        currentMaxSize = maxSize.coerceIn(480, 1920)
        currentFps = fps.coerceIn(15, 60)
        val (w, h) = computeCaptureDimensions(currentMaxSize)
        currentW = w
        currentH = h

        screenCapturer = ScreenCapturerAndroid(
            projectionPermissionData,
            object : MediaProjection.Callback() {
                override fun onStop() {
                    stopScreenCapture()
                    onMirrorStateChanged(false, "MediaProjection stopped by user or system")
                }
            },
        )
        surfaceHelper = SurfaceTextureHelper.create("BridgeCaptureThread", eglBase.eglBaseContext)
        videoSource = f.createVideoSource(true)
        screenCapturer?.initialize(surfaceHelper, context, videoSource?.capturerObserver)
        screenCapturer?.startCapture(w, h, currentFps)
        videoTrack = f.createVideoTrack("BRIDGE_VIDEO", videoSource)
        val sender = pc.addTrack(videoTrack, listOf("BRIDGE_STREAM"))
        try {
            val params = sender.parameters
            for (enc in params.encodings) {
                enc.maxBitrateBps = bitRateBps.coerceIn(500_000, 16_000_000)
                enc.maxFramerate = currentFps
            }
            sender.parameters = params
        } catch (_: Exception) {
        }
        registerDisplayListener()
        BridgeAccessibilityService.remoteSessionAuthorized = true
        onMirrorStateChanged(true, "Remote MediaProjection active (${w}x$h @ ${currentFps}fps)")
    }

    /**
     * Separate peer-to-peer WebRTC voice channel (Mac mic <-> Android app audio).
     * Intentionally distinct from cellular carrier SIM audio (blocked by EX_SECURITY on unrooted Android).
     */
    fun startVoipAudio(): Boolean {
        ensureFactory()
        val f = factory ?: return false
        val pc = peerConnection ?: return false
        if (voipActive.getAndSet(true)) return true
        return try {
            val constraints = MediaConstraints().apply {
                mandatory.add(MediaConstraints.KeyValuePair("googEchoCancellation", "true"))
                mandatory.add(MediaConstraints.KeyValuePair("googNoiseSuppression", "true"))
            }
            voipAudioSource = f.createAudioSource(constraints)
            voipAudioTrack = f.createAudioTrack("BRIDGE_VOIP_AUDIO", voipAudioSource)
            pc.addTrack(voipAudioTrack, listOf("BRIDGE_VOIP"))
            true
        } catch (_: Throwable) {
            voipActive.set(false)
            false
        }
    }

    fun stopVoipAudio() {
        voipActive.set(false)
        try { voipAudioTrack?.setEnabled(false) } catch (_: Exception) {}
        try { voipAudioTrack?.dispose() } catch (_: Exception) {}
        voipAudioTrack = null
        try { voipAudioSource?.dispose() } catch (_: Exception) {}
        voipAudioSource = null
    }

    private fun computeCaptureDimensions(maxSize: Int): Pair<Int, Int> {
        val dm = DisplayMetrics()
        val wm = context.getSystemService(Context.WINDOW_SERVICE) as WindowManager
        @Suppress("DEPRECATION")
        wm.defaultDisplay.getRealMetrics(dm)
        val rawW = dm.widthPixels.coerceAtLeast(480)
        val rawH = dm.heightPixels.coerceAtLeast(480)
        val longEdge = maxOf(rawW, rawH)
        val scale = if (longEdge > maxSize) maxSize.toDouble() / longEdge.toDouble() else 1.0
        val w = (((rawW * scale).toInt()) / 16) * 16
        val h = (((rawH * scale).toInt()) / 16) * 16
        return w.coerceAtLeast(320) to h.coerceAtLeast(320)
    }

    private fun registerDisplayListener() {
        displayListener?.let {
            try { displayManager.unregisterDisplayListener(it) } catch (_: Exception) {}
        }
        val listener = object : DisplayManager.DisplayListener {
            override fun onDisplayAdded(displayId: Int) {}
            override fun onDisplayRemoved(displayId: Int) {}
            override fun onDisplayChanged(displayId: Int) {
                val sc = screenCapturer ?: return
                val (newW, newH) = computeCaptureDimensions(currentMaxSize)
                if (newW != currentW || newH != currentH) {
                    currentW = newW
                    currentH = newH
                    try {
                        sc.changeCaptureFormat(newW, newH, currentFps)
                        onMirrorStateChanged(true, "Rotated capture to ${newW}x$newH @ ${currentFps}fps")
                    } catch (_: Exception) {
                    }
                }
            }
        }
        displayListener = listener
        displayManager.registerDisplayListener(listener, mainHandler)
    }

    fun stopScreenCapture() {
        BridgeAccessibilityService.remoteSessionAuthorized = false
        displayListener?.let {
            try { displayManager.unregisterDisplayListener(it) } catch (_: Exception) {}
        }
        displayListener = null
        try {
            screenCapturer?.stopCapture()
        } catch (_: Exception) {
        }
        screenCapturer?.dispose()
        screenCapturer = null
        videoTrack?.dispose()
        videoTrack = null
        videoSource?.dispose()
        videoSource = null
        surfaceHelper?.dispose()
        surfaceHelper = null
    }

    fun isBackpressured(): Boolean {
        val dc = dataChannel ?: return false
        return dc.state() == DataChannel.State.OPEN && dc.bufferedAmount() > DC_HIGH_WATER_BYTES
    }

    /**
     * Sends signed JSON safely over WebRTC DataChannel with transparent SCTP chunking
     * and bufferedAmount flow control so large file chunks & galleries never drop.
     */
    fun sendDataChannelText(text: String): Boolean {
        val dc = dataChannel ?: return false
        if (dc.state() != DataChannel.State.OPEN) return false
        synchronized(sendLock) {
            fun waitForSctpDrain(maxWaitMs: Long = 30_000L): Boolean {
                val deadline = System.currentTimeMillis() + maxWaitMs
                while (dc.state() == DataChannel.State.OPEN &&
                    dc.bufferedAmount() > DC_HIGH_WATER_BYTES &&
                    System.currentTimeMillis() < deadline
                ) {
                    try { Thread.sleep(30) } catch (_: InterruptedException) { return false }
                }
                return dc.state() == DataChannel.State.OPEN
            }

            fun sendFrameWithBackoff(bytes: ByteArray): Boolean {
                var attempts = 0
                while (dc.state() == DataChannel.State.OPEN && attempts < 10) {
                    if (dc.bufferedAmount() > DC_HIGH_WATER_BYTES && !waitForSctpDrain(15_000L)) {
                        return false
                    }
                    if (dc.send(DataChannel.Buffer(ByteBuffer.wrap(bytes), false))) {
                        return true
                    }
                    attempts++
                    try { Thread.sleep(40L * attempts) } catch (_: InterruptedException) { return false }
                }
                return false
            }

            if (!waitForSctpDrain()) return false

            val utf8 = text.toByteArray(Charsets.UTF_8)
            if (utf8.size <= DC_SAFE_TEXT_BYTES) {
                return sendFrameWithBackoff(utf8)
            }

            // Transparent SCTP fragmentation for >56 KB payloads (galleries, previews, listings)
            val fragId = UUID.randomUUID().toString().take(12)
            val charSliceLen = 40_000
            val total = (text.length + charSliceLen - 1) / charSliceLen
            for (idx in 0 until total) {
                val start = idx * charSliceLen
                val end = minOf(text.length, start + charSliceLen)
                val wrapper = JSONObject().apply {
                    put("__dc_frag", true)
                    put("id", fragId)
                    put("idx", idx)
                    put("total", total)
                    put("part", text.substring(start, end))
                }.toString()
                if (!sendFrameWithBackoff(wrapper.toByteArray(Charsets.UTF_8))) {
                    return false
                }
            }
            return true
        }
    }

    fun closeAll() {
        stopVoipAudio()
        stopScreenCapture()
        dataChannel?.close()
        dataChannel = null
        hasRemoteDesc = false
        pendingRemoteCandidates.clear()
        incomingFragments.clear()
        peerConnection?.close()
        peerConnection = null
    }

    private fun handleIncomingRawText(raw: String) {
        if (!raw.contains("\"__dc_frag\"")) {
            onDataChannelMessage(raw)
            return
        }
        try {
            val obj = JSONObject(raw)
            if (!obj.optBoolean("__dc_frag", false)) {
                onDataChannelMessage(raw)
                return
            }
            val id = obj.optString("id", "")
            val idx = obj.optInt("idx", -1)
            val total = obj.optInt("total", 0)
            val part = obj.optString("part", "")
            if (id.isEmpty() || idx < 0 || total <= 0 || idx >= total || total > 512) return

            val bucket = incomingFragments.getOrPut(id) { FragmentBucket(total) }
            bucket.parts[idx] = part
            if (bucket.parts.size == bucket.total) {
                incomingFragments.remove(id)
                val full = StringBuilder()
                for (i in 0 until bucket.total) {
                    full.append(bucket.parts[i] ?: return)
                }
                onDataChannelMessage(full.toString())
            } else if (incomingFragments.size > 32) {
                val cutoff = System.currentTimeMillis() - 30_000L
                incomingFragments.entries.removeIf { it.value.createdAt < cutoff }
            }
        } catch (_: Exception) {
        }
    }

    private fun wireDataChannel(dc: DataChannel) {
        dc.registerObserver(
            object : DataChannel.Observer {
                override fun onBufferedAmountChange(p0: Long) {}
                override fun onStateChange() {
                    val state = dc.state()
                    if (state == DataChannel.State.OPEN) {
                        refreshCandidateMode()
                        onDataChannelStateChanged(true, lastMode, null)
                    } else if (state == DataChannel.State.CLOSED) {
                        onDataChannelStateChanged(false, lastMode, "WebRTC DataChannel closed")
                    }
                }
                override fun onMessage(buffer: DataChannel.Buffer?) {
                    buffer ?: return
                    val bytes = ByteArray(buffer.data.remaining())
                    buffer.data.get(bytes)
                    handleIncomingRawText(String(bytes, Charsets.UTF_8))
                }
            },
        )
    }

    private fun simpleSdpObserver(onSuccess: () -> Unit): SdpObserver {
        return object : SdpObserver {
            override fun onCreateSuccess(p0: SessionDescription?) {}
            override fun onSetSuccess() = onSuccess()
            override fun onCreateFailure(p0: String?) {}
            override fun onSetFailure(p0: String?) {}
        }
    }
}
