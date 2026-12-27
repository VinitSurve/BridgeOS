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
import java.nio.ByteBuffer

class RemoteMirrorManager(
    private val context: Context,
    private val onSignalOutbound: (kind: String, payload: JSONObject) -> Unit,
    private val onDataChannelMessage: (String) -> Unit,
    private val onMirrorStateChanged: (running: Boolean, note: String) -> Unit,
) {
    private val eglBase: EglBase by lazy { EglBase.create() }
    private var factory: PeerConnectionFactory? = null
    private var peerConnection: PeerConnection? = null
    private var dataChannel: DataChannel? = null
    private var screenCapturer: ScreenCapturerAndroid? = null
    private var videoSource: VideoSource? = null
    private var videoTrack: VideoTrack? = null
    private var surfaceHelper: SurfaceTextureHelper? = null
    private var currentMaxSize: Int = 720
    private var currentFps: Int = 30
    private var currentW: Int = 720
    private var currentH: Int = 1600
    private val mainHandler = Handler(Looper.getMainLooper())
    private var displayListener: DisplayManager.DisplayListener? = null
    private val displayManager by lazy {
        context.getSystemService(Context.DISPLAY_SERVICE) as DisplayManager
    }

    fun ensureFactory() {
        if (factory != null) return
        PeerConnectionFactory.initialize(
            PeerConnectionFactory.InitializationOptions.builder(context.applicationContext)
                .createInitializationOptions(),
        )
        factory = PeerConnectionFactory.builder()
            .setVideoEncoderFactory(DefaultVideoEncoderFactory(eglBase.eglBaseContext, true, true))
            .setVideoDecoderFactory(DefaultVideoDecoderFactory(eglBase.eglBaseContext))
            .createPeerConnectionFactory()
    }

    fun startPeerConnection(iceConfigJson: JSONObject?) {
        ensureFactory()
        val iceServers = mutableListOf<PeerConnection.IceServer>()
        val arr: JSONArray? = iceConfigJson?.optJSONArray("iceServers")
        if (arr != null) {
            for (i in 0 until arr.length()) {
                val entry = arr.getJSONObject(i)
                val urlsArr = entry.optJSONArray("urls") ?: continue
                val urls = (0 until urlsArr.length()).map { urlsArr.getString(it) }
                val builder = PeerConnection.IceServer.builder(urls)
                val user = entry.optString("username", "")
                val cred = entry.optString("credential", "")
                if (user.isNotEmpty() && cred.isNotEmpty()) {
                    builder.setUsername(user).setPassword(cred)
                }
                iceServers.add(builder.createIceServer())
            }
        }
        if (iceServers.isEmpty()) {
            iceServers.add(
                PeerConnection.IceServer.builder(
                    listOf("stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"),
                ).createIceServer(),
            )
        }

        val rtcConfig = PeerConnection.RTCConfiguration(iceServers).apply {
            sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
        }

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
                    if (state == PeerConnection.IceConnectionState.FAILED) {
                        onMirrorStateChanged(
                            false,
                            "Direct WebRTC failed (NAT blocked). Configure custom TURN in Settings.",
                        )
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

    fun handleRemoteOffer(sdp: String) {
        val pc = peerConnection ?: return
        pc.setRemoteDescription(
            simpleSdpObserver {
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

    fun handleRemoteAnswer(sdp: String) {
        val pc = peerConnection ?: return
        if (pc.signalingState() == PeerConnection.SignalingState.HAVE_LOCAL_OFFER) {
            pc.setRemoteDescription(simpleSdpObserver {}, SessionDescription(SessionDescription.Type.ANSWER, sdp))
        }
    }

    fun addRemoteIceCandidate(candidateObj: JSONObject) {
        val sdp = candidateObj.optString("candidate", "")
        val sdpMid = candidateObj.optString("sdpMid", "0")
        val idx = candidateObj.optInt("sdpMLineIndex", 0)
        if (sdp.isNotEmpty()) {
            peerConnection?.addIceCandidate(IceCandidate(sdpMid, idx, sdp))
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

    fun sendDataChannelText(text: String): Boolean {
        val dc = dataChannel ?: return false
        if (dc.state() != DataChannel.State.OPEN) return false
        val buf = DataChannel.Buffer(ByteBuffer.wrap(text.toByteArray(Charsets.UTF_8)), false)
        return dc.send(buf)
    }

    fun closeAll() {
        stopScreenCapture()
        dataChannel?.close()
        dataChannel = null
        peerConnection?.close()
        peerConnection = null
    }

    private fun wireDataChannel(dc: DataChannel) {
        dc.registerObserver(
            object : DataChannel.Observer {
                override fun onBufferedAmountChange(p0: Long) {}
                override fun onStateChange() {}
                override fun onMessage(buffer: DataChannel.Buffer?) {
                    buffer ?: return
                    val bytes = ByteArray(buffer.data.remaining())
                    buffer.data.get(bytes)
                    onDataChannelMessage(String(bytes, Charsets.UTF_8))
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
