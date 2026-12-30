package dev.bridgeos.app.transport

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.media.AudioManager
import android.media.projection.MediaProjectionManager
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.net.NetworkCapabilities
import android.net.wifi.WifiManager
import android.os.BatteryManager
import android.os.Binder
import android.os.Build
import android.os.Environment
import android.os.IBinder
import android.os.StatFs
import android.service.notification.NotificationListenerService
import android.telephony.TelephonyManager
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import dev.bridgeos.app.clipboard.ClipboardSyncManager
import dev.bridgeos.app.comms.BridgeInCallService
import dev.bridgeos.app.comms.CallAudioBridgeManager
import dev.bridgeos.app.comms.ContactsSmsProvider
import dev.bridgeos.app.crypto.CryptoManager
import dev.bridgeos.app.crypto.CryptoUtils
import dev.bridgeos.app.crypto.PairedMacRecord
import dev.bridgeos.app.crypto.ReplayGuard
import dev.bridgeos.app.mirror.BridgeAccessibilityService
import dev.bridgeos.app.mirror.CustomTurnConfig
import dev.bridgeos.app.mirror.RemoteMirrorManager
import dev.bridgeos.app.mirror.ScreenH264Streamer
import dev.bridgeos.app.notifications.BridgeNotificationListener
import dev.bridgeos.app.protocol.PathSanitizer
import dev.bridgeos.app.protocol.ProtocolCodec
import dev.bridgeos.app.protocol.ProtocolConstants
import dev.bridgeos.app.protocol.QrOfferValidator
import dev.bridgeos.app.protocol.QrValidationResult
import dev.bridgeos.app.storage.StorageMediaProvider
import dev.bridgeos.app.ui.MainActivity
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.java_websocket.handshake.ClientHandshake
import org.java_websocket.server.WebSocketServer
import org.json.JSONObject
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.InetSocketAddress
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

data class BridgeRuntimeState(
    val running: Boolean = false,
    val activeTransport: String = "disconnected",
    val authState: String = "unauthenticated",
    val connectedMacName: String? = null,
    val lanIp: String? = null,
    val lastStatusNote: String = "Idle",
    val lastFailureCode: String? = null,
    val correlationId: String? = null,
    val cellularAudioNote: String = "Not tested yet",
)

data class PendingUsbPairOffer(
    val correlationId: String,
    val macId: String,
    val macName: String,
    val model: String,
    val fingerprint: String,
    val rawOfferJson: String,
    val expiresAt: Long,
)

private data class PendingPairExpectation(
    val expectedMacPubKeyB64: String,
    val candidateRecord: PairedMacRecord,
    val deferred: CompletableDeferred<Boolean>,
)

private sealed class PairingExchangeResult {
    data object Confirmed : PairingExchangeResult()
    data class ConnectFailed(val reason: String) : PairingExchangeResult()
    data class AckTimeout(val reason: String) : PairingExchangeResult()
    data class AckInvalid(val reason: String) : PairingExchangeResult()
}

class BridgeServerService : Service() {

    companion object {
        private const val TAG = "BridgeOSService"
        const val CHANNEL_ID = "bridgeos_service"
        const val NOTIFICATION_ID = 1001
        const val WS_PORT = 28183
        const val UDP_DISCOVERY_PORT = 28185
        const val ACTION_STOP = "dev.bridgeos.app.STOP_BRIDGE"
    }

    inner class LocalBinder : Binder() {
        fun getService(): BridgeServerService = this@BridgeServerService
    }

    private val binder = LocalBinder()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    // Strict FIFO dispatcher for inbound control & touch events so down -> move -> up never reorder
    private val controlFifoDispatcher = Executors.newSingleThreadExecutor { r ->
        Thread(r, "BridgeControlFIFO").apply { isDaemon = true }
    }.asCoroutineDispatcher()
    private val controlScope = CoroutineScope(SupervisorJob() + controlFifoDispatcher)
    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    private val mediaIoScope = CoroutineScope(SupervisorJob() + Dispatchers.IO.limitedParallelism(3))
    private val currentBrowseDir = java.util.concurrent.atomic.AtomicReference<String>("/")
    private val thumbnailInFlight = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()

    lateinit var crypto: CryptoManager
        private set
    lateinit var storageProvider: StorageMediaProvider
        private set
    lateinit var commsProvider: ContactsSmsProvider
        private set
    private val callAudioBridge by lazy {
        CallAudioBridgeManager { msgType, payload ->
            sendSignedToActiveMac(msgType, payload)
        }
    }
    private val directMediaServer by lazy {
        dev.bridgeos.app.storage.DirectHttpMediaServer(storageProvider)
    }
    lateinit var clipboardSync: ClipboardSyncManager
        private set
    lateinit var mirrorManager: RemoteMirrorManager
        private set
    lateinit var h264Streamer: ScreenH264Streamer
        private set

    private val replayGuard = ReplayGuard()
    private val httpClient = OkHttpClient.Builder()
        .pingInterval(20, TimeUnit.SECONDS)
        .build()

    private val _state = MutableStateFlow(BridgeRuntimeState())
    val state: StateFlow<BridgeRuntimeState> = _state

    private val _pendingUsbPairOffer = MutableStateFlow<PendingUsbPairOffer?>(null)
    val pendingUsbPairOffer: StateFlow<PendingUsbPairOffer?> = _pendingUsbPairOffer

    private val pendingPairConfirms = ConcurrentHashMap<String, PendingPairExpectation>()

    private var wsServer: BridgeWsServer? = null
    private var activeClientSocket: org.java_websocket.WebSocket? = null
    private var pairingSocket: WebSocket? = null
    @Volatile
    private var signalingSocket: WebSocket? = null
    @Volatile
    private var activeMacId: String? = null
    @Volatile
    private var signalingUrl: String = ""
    @Volatile
    private var manualRemoteStop: Boolean = false
    @Volatile
    private var lastNetworkSignature: String = ""
    @Volatile
    private var signalingBackoffAttempt: Int = 0
    private var signalingReconnectJob: Job? = null
    private var networkChangeDebounceJob: Job? = null
    private var telemetryJob: Job? = null
    private var discoveryJob: Job? = null

    private val netPrefs by lazy {
        getSharedPreferences("bridgeos_network_prefs", Context.MODE_PRIVATE)
    }

    // Companion call tracking fallback when system Dialer (e.g. Google/MIUI Dialer) holds ROLE_DIALER
    @Volatile
    private var fallbackCallId: String = ""
    @Volatile
    private var fallbackCallNumber: String = ""
    @Volatile
    private var fallbackContactName: String? = null
    @Volatile
    private var fallbackCallState: String = "idle"
    @Volatile
    private var fallbackStartedAt: Long = 0L
    @Volatile
    private var fallbackConnectedAt: Long? = null
    @Volatile
    private var fallbackMuted: Boolean = false
    @Volatile
    private var fallbackRoute: String = "earpiece"

    private val connectivityManager by lazy {
        getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
    }

    private fun handleNetworkTopologyChange(network: Network?, lp: LinkProperties? = null) {
        updateLanIpState()
        val sig = buildString {
            append(network?.networkHandle ?: 0L)
            append("|")
            append(lp?.interfaceName ?: "")
            append("|")
            append(lp?.linkAddresses?.joinToString(",") { it.address?.hostAddress ?: "" } ?: "")
        }
        if (sig == lastNetworkSignature && sig.isNotEmpty()) return
        val hadNetworkBefore = lastNetworkSignature.isNotEmpty()
        lastNetworkSignature = sig

        networkChangeDebounceJob?.cancel()
        networkChangeDebounceJob = scope.launch {
            delay(450)
            if (signalingUrl.isNotEmpty() && activeMacId != null && !manualRemoteStop) {
                if (hadNetworkBefore) {
                    Log.i(TAG, "[NET] Network changed ($sig) — refreshing Cloudflare signaling & ICE")
                    signalingSocket?.close(1000, "network_switch")
                    signalingSocket = null
                    signalingBackoffAttempt = 0
                    connectRemoteSignaling(signalingUrl, activeMacId, preserveActivePeer = true)
                } else if (signalingSocket == null) {
                    connectRemoteSignaling(signalingUrl, activeMacId, preserveActivePeer = true)
                }
            }
        }
    }

    private val networkCallback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            val lp = try { connectivityManager.getLinkProperties(network) } catch (_: Exception) { null }
            handleNetworkTopologyChange(network, lp)
        }

        override fun onLinkPropertiesChanged(network: Network, linkProperties: LinkProperties) {
            handleNetworkTopologyChange(network, linkProperties)
        }

        override fun onLost(network: Network) {
            updateLanIpState()
            if (mirrorManager.isDataChannelOpen()) {
                mirrorManager.requestIceRestart()
            }
        }
    }

    private val phoneStateReceiver = object : BroadcastReceiver() {
        @Suppress("DEPRECATION")
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action != TelephonyManager.ACTION_PHONE_STATE_CHANGED) return
            // Skip duplicate updates when full BridgeInCallService holds ROLE_DIALER
            if (BridgeInCallService.instance != null) return

            val stateStr = intent.getStringExtra(TelephonyManager.EXTRA_STATE) ?: return
            val incomingNum = intent.getStringExtra(TelephonyManager.EXTRA_INCOMING_NUMBER)
                ?.takeIf { it.isNotBlank() }

            val now = System.currentTimeMillis()
            when (stateStr) {
                TelephonyManager.EXTRA_STATE_RINGING -> {
                    fallbackCallNumber = incomingNum ?: fallbackCallNumber.ifEmpty { "Incoming Call" }
                    fallbackContactName = commsProvider.lookupContactName(fallbackCallNumber)
                    if (fallbackCallState != "ringing_incoming") {
                        fallbackCallId = "tel-$now"
                        fallbackStartedAt = now
                        fallbackConnectedAt = null
                    }
                    fallbackCallState = "ringing_incoming"
                }
                TelephonyManager.EXTRA_STATE_OFFHOOK -> {
                    if (!incomingNum.isNullOrBlank()) {
                        fallbackCallNumber = incomingNum
                        fallbackContactName = commsProvider.lookupContactName(incomingNum)
                    } else if (fallbackCallNumber.isEmpty()) {
                        fallbackCallNumber = "Cellular Call"
                    }
                    if (fallbackCallState != "active") {
                        if (fallbackCallId.isEmpty()) fallbackCallId = "tel-$now"
                        if (fallbackStartedAt == 0L) fallbackStartedAt = now
                        fallbackConnectedAt = now
                    }
                    fallbackCallState = "active"
                }
                TelephonyManager.EXTRA_STATE_IDLE -> {
                    fallbackCallState = "disconnected"
                    fallbackConnectedAt = null
                }
            }
            emitCurrentCallStatus()
            if (stateStr == TelephonyManager.EXTRA_STATE_IDLE) {
                fallbackCallId = ""
                fallbackCallNumber = ""
                fallbackContactName = null
            }
        }
    }

    override fun onBind(intent: Intent?): IBinder = binder

    override fun onCreate() {
        super.onCreate()
        crypto = CryptoManager(this)
        storageProvider = StorageMediaProvider(this)
        commsProvider = ContactsSmsProvider(this)

        clipboardSync = ClipboardSyncManager(this) { text, sha, bytes, sensitive ->
            sendSignedToActiveMac(
                "clipboard.sync",
                JSONObject().apply {
                    put("text", text)
                    put("sha256", sha)
                    put("byteLength", bytes)
                    put("isSensitive", sensitive)
                },
            )
        }

        mirrorManager = RemoteMirrorManager(
            context = this,
            onSignalOutbound = { kind, payload ->
                if (signalingSocket != null) {
                    sendSignalRelay(kind, payload)
                } else if (activeClientSocket?.isOpen == true && _state.value.authState == "authenticated") {
                    sendSignedToActiveMac(kind, payload)
                }
            },
            onDataChannelMessage = { raw ->
                scope.launch { handleInboundJson(raw, viaRemote = true) }
            },
            onMirrorStateChanged = { running, note ->
                sendSignedToActiveMac(
                    "mirror.status",
                    JSONObject().apply {
                        put("running", running)
                        put("streamMode", "webrtc")
                        put("accessibilityEnabled", BridgeAccessibilityService.instance != null)
                        put("note", note)
                    },
                )
            },
            onDataChannelStateChanged = { open, mode, detail ->
                if (open) {
                    _state.value = _state.value.copy(
                        activeTransport = mode,
                        lastFailureCode = null,
                        lastStatusNote = "WebRTC DataChannel open ($mode)",
                    )
                } else if (activeClientSocket?.isOpen != true) {
                    _state.value = _state.value.copy(
                        activeTransport = if (signalingSocket != null) "webrtc_signaling" else "disconnected",
                        authState = "unauthenticated",
                        lastStatusNote = detail ?: "WebRTC DataChannel disconnected",
                    )
                }
            },
        )

        h264Streamer = ScreenH264Streamer(
            context = this,
            onEncodedPacket = { packet ->
                val sock = activeClientSocket
                if (sock != null && sock.isOpen && _state.value.authState == "authenticated" && activeMacId != null) {
                    try {
                        sock.send(packet)
                        true
                    } catch (_: Exception) {
                        false
                    }
                } else {
                    false
                }
            },
            onStats = { stats ->
                sendSignedToActiveMac(
                    "mirror.status",
                    JSONObject().apply {
                        put("running", true)
                        put("streamMode", "${_state.value.activeTransport}_h264")
                        put("width", stats.width)
                        put("height", stats.height)
                        put("captureFps", stats.captureFps)
                        put("fps", stats.encoderFps)
                        put("sentFps", stats.sentFps)
                        put("droppedFrames", stats.droppedFrames)
                        put("queueDepth", stats.queueDepth)
                        put("bitrateBps", stats.bitrateBps)
                        put("encoderName", stats.encoderName)
                        put("accessibilityEnabled", BridgeAccessibilityService.instance != null)
                        put("gesturesCompleted", BridgeAccessibilityService.gesturesCompleted.get())
                        put("gesturesCancelled", BridgeAccessibilityService.gesturesCancelled.get())
                        put("note", "Streaming H.264 ${stats.width}x${stats.height} @ ${stats.sentFps}fps (${stats.encoderName})")
                    },
                )
            },
            onStopped = { reason ->
                sendSignedToActiveMac(
                    "mirror.status",
                    JSONObject().apply {
                        put("running", false)
                        put("accessibilityEnabled", BridgeAccessibilityService.instance != null)
                        put("note", reason)
                    },
                )
                promoteForegroundBaseNotification("Authenticated · ${_state.value.connectedMacName ?: "Ready"}")
            },
        )

        BridgeNotificationListener.onNotificationEvent = { action, item ->
            sendSignedToActiveMac(
                "notifications.event",
                JSONObject().apply {
                    put("action", action)
                    put("item", item)
                },
            )
        }
        BridgeNotificationListener.onListenerReady = {
            if (_state.value.authState == "authenticated") {
                val items = BridgeNotificationListener.instance?.getSnapshotArray() ?: org.json.JSONArray()
                sendSignedToActiveMac("notifications.snapshot", JSONObject().put("items", items))
            }
        }
        if (BridgeNotificationListener.instance == null &&
            NotificationManagerCompat.getEnabledListenerPackages(this).contains(packageName)
        ) {
            try {
                NotificationListenerService.requestRebind(
                    ComponentName(this, BridgeNotificationListener::class.java),
                )
            } catch (_: Exception) {
            }
        }

        BridgeInCallService.onCallStatusChanged = { statusJson ->
            sendSignedToActiveMac("calls.status", statusJson)
        }

        createNotificationChannel()
        promoteForegroundBaseNotification("Ready on port $WS_PORT")
        startLocalServerAndDiscovery()
        clipboardSync.start()
        try {
            val curNet = connectivityManager.activeNetwork
            val curLp = if (curNet != null) connectivityManager.getLinkProperties(curNet) else null
            if (curNet != null) {
                lastNetworkSignature = buildString {
                    append(curNet.networkHandle)
                    append("|")
                    append(curLp?.interfaceName ?: "")
                    append("|")
                    append(curLp?.linkAddresses?.joinToString(",") { it.address?.hostAddress ?: "" } ?: "")
                }
            }
            connectivityManager.registerDefaultNetworkCallback(networkCallback)
        } catch (_: Exception) {
        }
        try {
            ContextCompat.registerReceiver(
                this,
                phoneStateReceiver,
                IntentFilter(TelephonyManager.ACTION_PHONE_STATE_CHANGED),
                ContextCompat.RECEIVER_EXPORTED,
            )
        } catch (_: Exception) {
        }

        val probe = commsProvider.probeCellularCallAudioSupport()
        _state.value = _state.value.copy(
            running = true,
            lanIp = getWifiIpAddress(),
            cellularAudioNote = probe.note,
            lastStatusNote = "BridgeOS listening on :$WS_PORT (USB/LAN ready)",
        )

        // Auto-reconnect remote Cloudflare signaling if a paired Mac already has a signalingUrl saved
        val pairedWithSignal = crypto.listPairedMacs().firstOrNull { !it.revoked && !it.signalingUrl.isNullOrBlank() }
        if (pairedWithSignal?.signalingUrl != null) {
            connectRemoteSignaling(pairedWithSignal.signalingUrl, pairedWithSignal.deviceId)
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            emergencyDisconnect()
            stopSelf()
            return START_NOT_STICKY
        }
        return START_STICKY
    }

    override fun onDestroy() {
        super.onDestroy()
        try {
            connectivityManager.unregisterNetworkCallback(networkCallback)
        } catch (_: Exception) {
        }
        try {
            unregisterReceiver(phoneStateReceiver)
        } catch (_: Exception) {
        }
        clipboardSync.stop()
        h264Streamer.stop("Service destroyed")
        mirrorManager.closeAll()
        signalingReconnectJob?.cancel()
        networkChangeDebounceJob?.cancel()
        telemetryJob?.cancel()
        discoveryJob?.cancel()
        try {
            wsServer?.stop(500)
        } catch (_: Exception) {
        }
        signalingSocket?.close(1000, "Service stopped")
        pairingSocket?.close(1000, "Service stopped")
        scope.cancel()
        controlScope.cancel()
        mediaIoScope.cancel()
        controlFifoDispatcher.close()
        directMediaServer.stop()
    }

    fun emergencyDisconnect() {
        manualRemoteStop = true
        directMediaServer.revokeAll()
        signalingReconnectJob?.cancel()
        BridgeAccessibilityService.remoteSessionAuthorized = false
        h264Streamer.stop("Emergency disconnect")
        mirrorManager.closeAll()
        activeClientSocket?.close()
        activeClientSocket = null
        signalingSocket?.close(1000, "Emergency disconnect")
        signalingSocket = null
        _state.value = _state.value.copy(
            activeTransport = "disconnected",
            authState = "unauthenticated",
            connectedMacName = null,
            lastStatusNote = "Emergency disconnect triggered",
        )
    }

    fun getCustomTurnConfig(): CustomTurnConfig {
        return CustomTurnConfig(
            urls = netPrefs.getString("turn_urls", "") ?: "",
            username = netPrefs.getString("turn_user", "") ?: "",
            credential = netPrefs.getString("turn_cred", "") ?: "",
        )
    }

    fun saveCustomTurnConfig(cfg: CustomTurnConfig) {
        netPrefs.edit()
            .putString("turn_urls", cfg.urls.trim())
            .putString("turn_user", cfg.username.trim())
            .putString("turn_cred", cfg.credential)
            .apply()
    }

    fun approvePendingUsbPairing(onResult: (Boolean, String) -> Unit) {
        val pending = _pendingUsbPairOffer.value ?: run {
            onResult(false, "No pending USB pairing offer")
            return
        }
        _pendingUsbPairOffer.value = null
        pairWithQrOffer(pending.rawOfferJson, onResult)
    }

    fun rejectPendingUsbPairing() {
        val pending = _pendingUsbPairOffer.value ?: return
        _pendingUsbPairOffer.value = null
        Log.i(TAG, "[PAIR:${pending.correlationId}] User rejected USB pairing request from ${pending.macName}")
        sendSignedUnpairedReply(
            type = "auth.reject",
            targetId = pending.macId,
            payload = JSONObject().apply {
                put("code", "AUTHENTICATION_FAILED")
                put("correlationId", pending.correlationId)
                put("message", "Pairing request was rejected on Android.")
            },
        )
        _state.value = _state.value.copy(
            lastFailureCode = "AUTHENTICATION_FAILED",
            lastStatusNote = "[${pending.correlationId}] Rejected pairing from ${pending.macName}",
        )
    }

    fun pairWithQrOffer(rawQrJson: String, onResult: (Boolean, String) -> Unit) {
        val corrId = UUID.randomUUID().toString().take(8)
        scope.launch {
            Log.i(TAG, "[PAIR:$corrId] Validating pairing offer (len=${rawQrJson.length})")
            val validated = when (val res = QrOfferValidator.validateAndExtract(rawQrJson, crypto::verifySignature)) {
                is QrValidationResult.Invalid -> {
                    Log.w(TAG, "[PAIR:$corrId] Validation failed: ${res.message}")
                    _state.value = _state.value.copy(
                        correlationId = corrId,
                        lastFailureCode = res.code,
                        lastStatusNote = "[$corrId] ${res.message}",
                    )
                    onResult(false, res.message)
                    return@launch
                }
                is QrValidationResult.Valid -> res.offer
            }

            val macId = validated.macId
            val macName = validated.macName
            val macPub = validated.publicKeySpkiB64
            val fp = validated.fingerprint
            val sigUrl = validated.signalingUrl
            val primaryHost = validated.endpoints.firstOrNull()?.first ?: "127.0.0.1"
            val primaryPort = validated.endpoints.firstOrNull()?.second ?: 28184

            val myId = crypto.getOrCreateIdentity()
            val acceptPayload = JSONObject().apply {
                put("correlationId", corrId)
                put("deviceName", myId.deviceName)
                put("model", myId.model)
                put("osVersion", myId.osVersion)
                put("publicKeySpkiB64", myId.publicKeySpkiB64)
                put("fingerprint", myId.fingerprint)
                put("challengeNonce", validated.challengeNonce)
                getWifiIpAddress()?.let { put("lanIp", it) }
                put("wsPort", WS_PORT)
            }
            val acceptMsg = ProtocolCodec.createSignedEnvelope(
                crypto = crypto,
                type = "pair.accept",
                senderId = myId.deviceId,
                targetId = macId,
                payload = acceptPayload,
            )

            var confirmed = false
            var lastErrorCode = "WEBSOCKET_CONNECT_FAILED"
            var lastErrorMsg = "WEBSOCKET_CONNECT_FAILED: Could not reach Mac pairing endpoints."

            val candidateRecord = PairedMacRecord(
                deviceId = macId,
                deviceName = macName,
                publicKeySpkiB64 = macPub,
                fingerprint = fp,
                pairedAt = System.currentTimeMillis(),
                revoked = false,
                lastHost = primaryHost,
                lastPort = primaryPort,
                signalingUrl = sigUrl,
            )

            // Path 1: reuse already-open USB/LAN :28183 WebSocket if available
            val existingSocket = activeClientSocket
            if (existingSocket != null && existingSocket.isOpen) {
                Log.i(TAG, "[PAIR:$corrId] Sending pair.accept over open active WebSocket")
                val confirmDeferred = CompletableDeferred<Boolean>()
                pendingPairConfirms[macId] = PendingPairExpectation(macPub, candidateRecord, confirmDeferred)
                try {
                    existingSocket.send(acceptMsg)
                    val acked = withTimeoutOrNull(6_000L) { confirmDeferred.await() } == true
                    if (acked) {
                        confirmed = true
                    } else {
                        lastErrorCode = "PAIRING_ACK_TIMEOUT"
                        lastErrorMsg = "PAIRING_ACK_TIMEOUT: Active socket sent pair.accept but Mac did not confirm within 6s."
                    }
                } catch (e: Exception) {
                    lastErrorCode = "WEBSOCKET_CONNECT_FAILED"
                    lastErrorMsg = "WEBSOCKET_CONNECT_FAILED: Active socket send failed (${e.message})"
                } finally {
                    pendingPairConfirms.remove(macId)
                }
            }

            // Path 2: try Mac pairing server (:28184) over LAN IPs and USB reverse 127.0.0.1:28184
            if (!confirmed) {
                val targetUrls = (validated.endpoints.map { (h, p) -> "ws://$h:$p" } + "ws://127.0.0.1:28184").distinct()
                val attemptErrors = mutableListOf<String>()
                for (url in targetUrls) {
                    Log.i(TAG, "[PAIR:$corrId] Attempting pairing WebSocket $url")
                    when (val ex = sendPairingExchange(url, acceptMsg, macId, macPub, corrId)) {
                        is PairingExchangeResult.Confirmed -> {
                            confirmed = true
                            break
                        }
                        is PairingExchangeResult.AckInvalid -> {
                            lastErrorCode = "AUTHENTICATION_FAILED"
                            lastErrorMsg = ex.reason
                            attemptErrors.add("$url -> ${ex.reason}")
                            break
                        }
                        is PairingExchangeResult.AckTimeout -> {
                            lastErrorCode = "PAIRING_ACK_TIMEOUT"
                            lastErrorMsg = ex.reason
                            attemptErrors.add("$url -> ${ex.reason}")
                            break
                        }
                        is PairingExchangeResult.ConnectFailed -> {
                            attemptErrors.add("$url (${ex.reason})")
                        }
                    }
                }
                if (!confirmed && lastErrorCode == "WEBSOCKET_CONNECT_FAILED") {
                    lastErrorMsg = "WEBSOCKET_CONNECT_FAILED: Could not connect to Mac (${attemptErrors.joinToString("; ")})"
                }
            }

            if (!confirmed) {
                Log.w(TAG, "[PAIR:$corrId] Pairing failed: $lastErrorMsg")
                _state.value = _state.value.copy(
                    correlationId = corrId,
                    lastFailureCode = lastErrorCode,
                    lastStatusNote = "[$corrId] $lastErrorMsg",
                )
                onResult(false, lastErrorMsg)
                return@launch
            }

            crypto.upsertPairedMac(candidateRecord)
            activeMacId = macId

            if (sigUrl != null) {
                signalingUrl = sigUrl
                connectRemoteSignaling(sigUrl, macId)
            }

            val isTransportOpen = activeClientSocket?.isOpen == true
            _state.value = _state.value.copy(
                connectedMacName = macName,
                authState = if (isTransportOpen) "authenticated" else _state.value.authState,
                lastFailureCode = null,
                correlationId = corrId,
                lastStatusNote = "[$corrId] Paired & confirmed with $macName",
            )
            if (isTransportOpen) {
                updateNotification("Authenticated · $macName")
                sendSignedToActiveMac("device.telemetry", collectTelemetry())
            }
            Log.i(TAG, "[PAIR:$corrId] Pairing completed & confirmed for $macId ($fp)")
            onResult(true, "Paired with $macName ($fp)")
        }
    }

    private suspend fun sendPairingExchange(
        wsUrl: String,
        acceptMessage: String,
        expectedMacId: String,
        expectedMacPubKeyB64: String,
        corrId: String,
    ): PairingExchangeResult {
        val result = CompletableDeferred<PairingExchangeResult>()
        val pairingClient = httpClient.newBuilder()
            .connectTimeout(3, TimeUnit.SECONDS)
            .readTimeout(8, TimeUnit.SECONDS)
            .build()
        val req = Request.Builder().url(wsUrl).build()
        pairingSocket?.cancel()
        val ws = pairingClient.newWebSocket(
            req,
            object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    val queued = webSocket.send(acceptMessage)
                    if (!queued) {
                        result.complete(PairingExchangeResult.ConnectFailed("Failed to enqueue pair.accept"))
                    }
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    val verified = ProtocolCodec.verifyAndDecodeWithPublicKey(
                        rawJson = text,
                        expectedPublicKeySpkiB64 = expectedMacPubKeyB64,
                        verifySig = crypto::verifySignature,
                        replayGuard = replayGuard,
                    )
                    val decoded = verified.getOrElse { err ->
                        Log.w(TAG, "[PAIR:$corrId] Invalid pair.confirm from $wsUrl: ${err.message}")
                        result.complete(
                            PairingExchangeResult.AckInvalid("AUTHENTICATION_FAILED: Invalid pair.confirm (${err.message})"),
                        )
                        return
                    }
                    if (decoded.type == "pair.confirm" &&
                        decoded.senderId == expectedMacId &&
                        decoded.payload.optBoolean("accepted", false)
                    ) {
                        result.complete(PairingExchangeResult.Confirmed)
                        webSocket.close(1000, "pair_confirmed")
                    }
                }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    result.complete(PairingExchangeResult.ConnectFailed(t.message ?: "connect failed"))
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    result.complete(PairingExchangeResult.AckTimeout("PAIRING_ACK_TIMEOUT: Socket closed before pair.confirm ($reason)"))
                }
            },
        )
        pairingSocket = ws
        return withTimeoutOrNull(5_500L) { result.await() } ?: run {
            ws.cancel()
            PairingExchangeResult.AckTimeout("PAIRING_ACK_TIMEOUT: Timed out waiting for pair.confirm from $wsUrl")
        }
    }

    fun connectRemoteSignaling(
        workerBaseUrl: String,
        peerMacId: String? = null,
        preserveActivePeer: Boolean = false,
    ) {
        val base = workerBaseUrl.trim().removeSuffix("/")
        if (base.isEmpty()) return
        manualRemoteStop = false
        signalingUrl = base
        val targetMac = peerMacId ?: crypto.listPairedMacs().firstOrNull { !it.revoked }?.deviceId ?: return
        activeMacId = targetMac
        val myId = crypto.getOrCreateIdentity()
        val roomId = CryptoUtils.sha256Hex(
            listOf(myId.deviceId, targetMac).sorted().joinToString(":").toByteArray(Charsets.UTF_8),
        ).take(32)

        val keepExistingPeer = preserveActivePeer && mirrorManager.hasActivePeerConnection()
        signalingReconnectJob?.cancel()
        scope.launch {
            if (!keepExistingPeer) {
                val iceConfig = try {
                    val resp = httpClient.newCall(Request.Builder().url("$base/ice-config").build()).execute()
                    resp.body?.string()?.let { JSONObject(it) }
                } catch (_: Exception) {
                    null
                }
                mirrorManager.startPeerConnection(iceConfig, getCustomTurnConfig())
            }

            val wsUrl = base.replaceFirst("http", "ws") + "/rooms/$roomId/ws"
            val req = Request.Builder().url(wsUrl).build()
            signalingSocket?.close(1000, "Reconnect")
            signalingSocket = httpClient.newWebSocket(
                req,
                object : WebSocketListener() {
                    override fun onOpen(webSocket: WebSocket, response: Response) {
                        signalingBackoffAttempt = 0
                        val reg = buildWorkerSignal("register", null, JSONObject().put("role", "phone"), includePubKey = true)
                        webSocket.send(reg)
                        _state.value = _state.value.copy(
                            activeTransport = if (mirrorManager.isDataChannelOpen()) mirrorManager.currentTransportMode() else "webrtc_signaling",
                            lastStatusNote = "Registered on Cloudflare signaling room",
                        )
                        if (keepExistingPeer) {
                            mirrorManager.requestIceRestart()
                        }
                    }

                    override fun onMessage(webSocket: WebSocket, text: String) {
                        val obj = try { JSONObject(text) } catch (_: Exception) { return }
                        val msgType = obj.optString("type")
                        if (msgType == "registered") {
                            val peers = obj.optJSONArray("otherPeers")
                            if (peers != null && peers.length() > 0) {
                                sendSignalRelay("rtc.ready", JSONObject())
                            }
                            return
                        }
                        if (msgType == "peer_online") {
                            sendSignalRelay("rtc.ready", JSONObject())
                            return
                        }
                        if (msgType == "peer_offline") {
                            _state.value = _state.value.copy(lastStatusNote = "Mac went offline on remote signaling")
                            return
                        }
                        if (msgType == "relayed") {
                            val payload = obj.optJSONObject("payload") ?: return
                            when (payload.optString("kind")) {
                                "rtc.offer" -> mirrorManager.handleRemoteOffer(payload.optString("sdp"))
                                "rtc.answer" -> mirrorManager.handleRemoteAnswer(payload.optString("sdp"))
                                "rtc.ice_candidate" -> payload.optJSONObject("candidate")?.let {
                                    mirrorManager.addRemoteIceCandidate(it)
                                }
                                "rtc.ice_restart" -> {
                                    mirrorManager.requestIceRestart()
                                }
                            }
                        }
                    }

                    override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                        if (signalingSocket === webSocket) {
                            signalingSocket = null
                            if (code != 1000 && !manualRemoteStop) {
                                scheduleSignalingReconnect()
                            }
                        }
                    }

                    override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                        if (signalingSocket === webSocket || signalingSocket == null) {
                            signalingSocket = null
                            _state.value = _state.value.copy(
                                lastStatusNote = "Signaling disconnected (${t.message ?: "network switch"}) — retrying...",
                            )
                            if (!manualRemoteStop) {
                                scheduleSignalingReconnect()
                            }
                        }
                    }
                },
            )
        }
    }

    private fun scheduleSignalingReconnect() {
        if (manualRemoteStop || signalingUrl.isBlank() || activeMacId == null) return
        if (signalingReconnectJob?.isActive == true) return
        val attempt = signalingBackoffAttempt++
        val delayMs = minOf(30_000L, 2_000L shl attempt.coerceAtMost(4))
        signalingReconnectJob = scope.launch {
            delay(delayMs)
            if (!manualRemoteStop && signalingSocket == null && signalingUrl.isNotBlank()) {
                Log.i(TAG, "[NET] Attempting Cloudflare signaling reconnect (attempt ${attempt + 1})")
                connectRemoteSignaling(signalingUrl, activeMacId, preserveActivePeer = true)
            }
        }
    }

    private fun buildWorkerSignal(
        type: String,
        targetId: String?,
        payload: JSONObject,
        includePubKey: Boolean = false,
    ): String {
        val myId = crypto.getOrCreateIdentity()
        val ts = System.currentTimeMillis()
        val nonce = ProtocolCodec.randomNonceB64(18)
        val unsigned = JSONObject().apply {
            put("v", ProtocolConstants.VERSION)
            put("type", type)
            put("senderId", myId.deviceId)
            if (targetId != null) put("targetId", targetId)
            put("timestamp", ts)
            put("nonce", nonce)
            put("payload", payload)
        }
        val sig = crypto.signData(CryptoUtils.canonicalJson(unsigned).toByteArray(Charsets.UTF_8))
        unsigned.put("signatureB64", sig)
        if (includePubKey) unsigned.put("publicKeySpkiB64", myId.publicKeySpkiB64)
        return unsigned.toString()
    }

    private fun sendSignalRelay(kind: String, payload: JSONObject) {
        val target = activeMacId ?: return
        val full = JSONObject(payload.toString()).put("kind", kind)
        signalingSocket?.send(buildWorkerSignal("relay", target, full))
    }

    fun startProjectionCapture(
        resultCode: Int,
        resultData: Intent,
        maxSize: Int = 1080,
        fps: Int = 30,
        bitRateBps: Int = 6_000_000,
        streamMode: String = "auto",
    ) {
        if (_state.value.authState != "authenticated" || activeMacId == null) {
            Log.w(TAG, "[MIRROR] Rejected MediaProjection capture start because Mac session is not authenticated")
            return
        }
        promoteForegroundMediaProjectionNotification("Screen mirroring live (${_state.value.connectedMacName ?: "Mac"})")

        val useLocalH264 = (streamMode != "webrtc") && (activeClientSocket?.isOpen == true)
        if (useLocalH264) {
            val mpm = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
            val projection = mpm.getMediaProjection(resultCode, resultData)
            if (projection == null) {
                Log.e(TAG, "[MIRROR] Failed to obtain MediaProjection instance")
                return
            }
            mirrorManager.stopScreenCapture()
            h264Streamer.start(
                projection = projection,
                maxSize = maxSize,
                fps = fps,
                bitRateBps = bitRateBps,
            )
        } else {
            h264Streamer.stop("Switching to WebRTC stream")
            mirrorManager.startScreenCapture(
                projectionPermissionData = resultData,
                maxSize = maxSize,
                fps = fps,
                bitRateBps = bitRateBps,
            )
        }
    }

    private fun promoteForegroundBaseNotification(text: String) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val type = ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE or
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
            ServiceCompat.startForeground(this, NOTIFICATION_ID, buildNotification(text), type)
        } else {
            startForeground(NOTIFICATION_ID, buildNotification(text))
        }
    }

    private fun promoteForegroundMediaProjectionNotification(text: String) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val type = ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE or
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC or
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
            ServiceCompat.startForeground(this, NOTIFICATION_ID, buildNotification(text), type)
        } else {
            startForeground(NOTIFICATION_ID, buildNotification(text))
        }
    }

    private fun startLocalServerAndDiscovery() {
        wsServer = BridgeWsServer(InetSocketAddress("0.0.0.0", WS_PORT)).apply {
            isReuseAddr = true
            isTcpNoDelay = true
            start()
        }

        telemetryJob = scope.launch {
            while (isActive) {
                val hasTransport = activeClientSocket?.isOpen == true || mirrorManager.isDataChannelOpen()
                if (hasTransport &&
                    _state.value.authState == "authenticated" &&
                    activeMacId != null &&
                    !(state.value.activeTransport.startsWith("webrtc") && mirrorManager.isBackpressured())
                ) {
                    sendSignedToActiveMac("device.telemetry", collectTelemetry())
                }
                delay(5000)
            }
        }

        discoveryJob = scope.launch {
            val id = crypto.getOrCreateIdentity()
            while (isActive) {
                val ip = getWifiIpAddress()
                if (ip != null) {
                    try {
                        DatagramSocket().use { sock ->
                            sock.broadcast = true
                            val msg = JSONObject().apply {
                                put("deviceId", id.deviceId)
                                put("deviceName", id.deviceName)
                                put("model", id.model)
                                put("host", ip)
                                put("port", WS_PORT)
                                put("fingerprint", id.fingerprint)
                                put("discoveredAt", System.currentTimeMillis())
                            }.toString().toByteArray(Charsets.UTF_8)
                            val packet = DatagramPacket(
                                msg,
                                msg.size,
                                InetAddress.getByName("255.255.255.255"),
                                UDP_DISCOVERY_PORT,
                            )
                            sock.send(packet)
                        }
                    } catch (_: Exception) {
                    }
                }
                delay(4000)
            }
        }
    }

    private inner class BridgeWsServer(addr: InetSocketAddress) : WebSocketServer(addr) {
        override fun onOpen(conn: org.java_websocket.WebSocket, handshake: ClientHandshake?) {
            val prev = activeClientSocket
            if (prev != null && prev !== conn && prev.isOpen) {
                Log.i(TAG, "[TRANSPORT] Closing superseded WebSocket before attaching new connection")
                try {
                    prev.close(1000, "superseded")
                } catch (_: Exception) {
                }
            }
            activeClientSocket = conn
            val remoteIp = conn.remoteSocketAddress?.address?.hostAddress ?: ""
            val mode = if (remoteIp == "127.0.0.1" || remoteIp == "::1") "usb" else "lan"
            Log.i(TAG, "[TRANSPORT] Inbound WebSocket opened mode=$mode remote=$remoteIp")
            _state.value = _state.value.copy(
                activeTransport = mode,
                authState = "unauthenticated",
                lastFailureCode = null,
                lastStatusNote = "Transport open via ${mode.uppercase()} — awaiting auth handshake",
            )
            promoteForegroundBaseNotification("Transport open (${mode.uppercase()}) — awaiting auth")
        }

        override fun onClose(conn: org.java_websocket.WebSocket?, code: Int, reason: String?, remote: Boolean) {
            if (activeClientSocket == conn) {
                activeClientSocket = null
                BridgeAccessibilityService.remoteSessionAuthorized = false
                directMediaServer.revokeAll()
                h264Streamer.stop("USB/LAN socket closed ($code)")
                mirrorManager.stopScreenCapture()
                Log.i(TAG, "[TRANSPORT] Active WebSocket closed code=$code")
                _state.value = _state.value.copy(
                    activeTransport = "disconnected",
                    authState = "unauthenticated",
                    lastStatusNote = "Mac disconnected",
                )
                promoteForegroundBaseNotification("Ready on port $WS_PORT")
            }
        }

        override fun onMessage(conn: org.java_websocket.WebSocket, message: String) {
            controlScope.launch { handleInboundJson(message, viaRemote = false) }
        }

        override fun onError(conn: org.java_websocket.WebSocket?, ex: Exception?) {}
        override fun onStart() {}
    }

    private fun sendSignedUnpairedReply(type: String, targetId: String?, payload: JSONObject) {
        val myId = crypto.getOrCreateIdentity()
        val fullPayload = JSONObject(payload.toString()).apply {
            put("publicKeySpkiB64", myId.publicKeySpkiB64)
            put("fingerprint", myId.fingerprint)
            put("deviceName", myId.deviceName)
        }
        val msg = ProtocolCodec.createSignedEnvelope(
            crypto = crypto,
            type = type,
            senderId = myId.deviceId,
            targetId = targetId,
            payload = fullPayload,
        )
        if (state.value.activeTransport.startsWith("webrtc") && mirrorManager.isDataChannelOpen()) {
            if (mirrorManager.sendDataChannelText(msg)) return
        }
        val localSock = activeClientSocket
        if (localSock != null && localSock.isOpen) {
            try {
                localSock.send(msg)
                return
            } catch (_: Exception) {
            }
        }
        mirrorManager.sendDataChannelText(msg)
    }

    private suspend fun handleInboundJson(rawJson: String, viaRemote: Boolean) {
        val outer = try {
            JSONObject(rawJson)
        } catch (_: Exception) {
            return
        }
        val version = outer.optInt("v", -1)
        val outerType = outer.optString("type", "")
        val outerSenderId = outer.optString("senderId", "")
        val outerPayload = outer.optJSONObject("payload")

        if (version != ProtocolConstants.VERSION) {
            Log.w(TAG, "[PROTO] Rejected version=$version type=$outerType sender=$outerSenderId")
            sendSignedUnpairedReply(
                type = "auth.reject",
                targetId = outerSenderId.takeIf { it.isNotEmpty() },
                payload = JSONObject().apply {
                    put("code", "PROTOCOL_VERSION_MISMATCH")
                    put("message", "PROTOCOL_VERSION_MISMATCH: Unsupported protocol version $version")
                },
            )
            return
        }

        // Handle pending pair.confirm over open USB/LAN channel before sender is saved
        if (outerType == "pair.confirm") {
            val expectation = pendingPairConfirms[outerSenderId]
            if (expectation != null) {
                val res = ProtocolCodec.verifyAndDecodeWithPublicKey(
                    rawJson = rawJson,
                    expectedPublicKeySpkiB64 = expectation.expectedMacPubKeyB64,
                    verifySig = crypto::verifySignature,
                    replayGuard = replayGuard,
                )
                val ok = res.getOrNull()?.payload?.optBoolean("accepted", false) == true
                if (ok) {
                    crypto.upsertPairedMac(expectation.candidateRecord)
                    activeMacId = outerSenderId
                } else {
                    Log.w(TAG, "[PAIR] Rejected invalid pair.confirm over active channel from $outerSenderId")
                }
                expectation.deferred.complete(ok)
                return
            }
        }

        // Handle pre-trust auth.challenge & USB/LAN pair.qr_offer before trusted-only filter
        if (outerType == "auth.challenge" && outerPayload != null) {
            val corrId = outerPayload.optString("correlationId", outer.optString("id", "").take(8))
            val allPaired = crypto.listPairedMacs()
            val macRecord = allPaired.firstOrNull { it.deviceId == outerSenderId }
            if (macRecord == null) {
                Log.w(TAG, "[AUTH:$corrId] DEVICE_NOT_REGISTERED sender=$outerSenderId")
                _state.value = _state.value.copy(
                    authState = "unauthenticated",
                    correlationId = corrId,
                    lastFailureCode = "DEVICE_NOT_REGISTERED",
                    lastStatusNote = "[$corrId] DEVICE_NOT_REGISTERED: Unpaired Mac connected",
                )
                sendSignedUnpairedReply(
                    type = "auth.reject",
                    targetId = outerSenderId.takeIf { it.isNotEmpty() },
                    payload = JSONObject().apply {
                        put("code", "DEVICE_NOT_REGISTERED")
                        put("correlationId", corrId)
                        put("message", "Mac is not registered on this Android phone. Scan QR on Mac or approve USB pairing.")
                    },
                )
                return
            }
            if (macRecord.revoked) {
                Log.w(TAG, "[AUTH:$corrId] Revoked Mac attempted auth sender=$outerSenderId")
                _state.value = _state.value.copy(
                    authState = "unauthenticated",
                    correlationId = corrId,
                    lastFailureCode = "AUTHENTICATION_FAILED",
                    lastStatusNote = "[$corrId] AUTHENTICATION_FAILED: Mac is revoked",
                )
                sendSignedUnpairedReply(
                    type = "auth.reject",
                    targetId = outerSenderId,
                    payload = JSONObject().apply {
                        put("code", "AUTHENTICATION_FAILED")
                        put("correlationId", corrId)
                        put("message", "Mac device credentials have been revoked on Android.")
                    },
                )
                return
            }
            val verified = ProtocolCodec.verifyAndDecode(rawJson, crypto, replayGuard)
            verified.getOrElse { err ->
                Log.w(TAG, "[AUTH:$corrId] Challenge signature/replay error: ${err.message}")
                _state.value = _state.value.copy(
                    authState = "unauthenticated",
                    correlationId = corrId,
                    lastFailureCode = "AUTHENTICATION_FAILED",
                    lastStatusNote = "[$corrId] AUTHENTICATION_FAILED: ${err.message}",
                )
                sendSignedUnpairedReply(
                    type = "auth.reject",
                    targetId = outerSenderId,
                    payload = JSONObject().apply {
                        put("code", "AUTHENTICATION_FAILED")
                        put("correlationId", corrId)
                        put("message", "Challenge authentication failed: ${err.message}")
                    },
                )
                return
            }
            activeMacId = outerSenderId
            val myId = crypto.getOrCreateIdentity()
            val transportMode = if (viaRemote) mirrorManager.currentTransportMode() else _state.value.activeTransport
            _state.value = _state.value.copy(
                connectedMacName = macRecord.deviceName,
                activeTransport = transportMode,
                authState = "authenticated",
                correlationId = corrId,
                lastFailureCode = null,
                lastStatusNote = "[$corrId] Authenticated ${macRecord.deviceName} (${transportMode.uppercase()})",
            )
            updateNotification("Authenticated · ${macRecord.deviceName}")
            sendSignedToActiveMac(
                "auth.response",
                JSONObject().apply {
                    put("correlationId", corrId)
                    put("challengeNonce", outerPayload.optString("nonce", ""))
                    put("deviceName", myId.deviceName)
                    put("model", myId.model)
                    put("osVersion", myId.osVersion)
                    put("publicKeySpkiB64", myId.publicKeySpkiB64)
                    put("fingerprint", myId.fingerprint)
                    put("authenticated", true)
                },
            )
            sendSignedToActiveMac("device.telemetry", collectTelemetry())
            emitCurrentCallStatus()
            Log.i(TAG, "[AUTH:$corrId] Authenticated Mac ${macRecord.deviceName} ($outerSenderId)")
            return
        }

        if (outerType == "pair.qr_offer" && outerPayload != null) {
            val corrId = outerPayload.optString("correlationId", outer.optString("id", "").take(8))
            val offerObj = outerPayload.optJSONObject("offer")
            val senderPub = offerObj?.optString("publicKeySpkiB64", "") ?: ""
            if (offerObj == null || senderPub.isEmpty()) {
                sendSignedUnpairedReply(
                    type = "auth.reject",
                    targetId = outerSenderId.takeIf { it.isNotEmpty() },
                    payload = JSONObject().apply {
                        put("code", "QR_INVALID_FORMAT")
                        put("correlationId", corrId)
                        put("message", "QR_INVALID_FORMAT: Missing offer payload in pair.qr_offer")
                    },
                )
                return
            }
            val envCheck = ProtocolCodec.verifyAndDecodeWithPublicKey(
                rawJson = rawJson,
                expectedPublicKeySpkiB64 = senderPub,
                verifySig = crypto::verifySignature,
                replayGuard = replayGuard,
            )
            if (envCheck.isFailure) {
                val errMsg = envCheck.exceptionOrNull()?.message ?: "signature invalid"
                Log.w(TAG, "[PAIR:$corrId] Rejected pair.qr_offer envelope: $errMsg")
                sendSignedUnpairedReply(
                    type = "auth.reject",
                    targetId = outerSenderId,
                    payload = JSONObject().apply {
                        put("code", "QR_SIGNATURE_INVALID")
                        put("correlationId", corrId)
                        put("message", "QR_SIGNATURE_INVALID: Outer envelope verification failed ($errMsg)")
                    },
                )
                return
            }
            val rawOffer = offerObj.toString()
            when (val res = QrOfferValidator.validateAndExtract(rawOffer, crypto::verifySignature)) {
                is QrValidationResult.Invalid -> {
                    Log.w(TAG, "[PAIR:$corrId] Rejected USB pair.qr_offer: ${res.message}")
                    sendSignedUnpairedReply(
                        type = "auth.reject",
                        targetId = outerSenderId,
                        payload = JSONObject().apply {
                            put("code", res.code)
                            put("correlationId", corrId)
                            put("message", res.message)
                        },
                    )
                }
                is QrValidationResult.Valid -> {
                    val offer = res.offer
                    Log.i(TAG, "[PAIR:$corrId] Received valid USB pair.qr_offer from ${offer.macName} (${offer.fingerprint})")
                    _pendingUsbPairOffer.value = PendingUsbPairOffer(
                        correlationId = corrId,
                        macId = offer.macId,
                        macName = offer.macName,
                        model = offer.model,
                        fingerprint = offer.fingerprint,
                        rawOfferJson = rawOffer,
                        expiresAt = offer.expiresAt,
                    )
                    _state.value = _state.value.copy(
                        correlationId = corrId,
                        lastStatusNote = "[$corrId] Tap Approve Pairing on Android to pair ${offer.macName}",
                    )
                }
            }
            return
        }

        val decoded = ProtocolCodec.verifyAndDecode(rawJson, crypto, replayGuard).getOrElse { err ->
            Log.w(TAG, "[PROTO] Dropped message type=$outerType sender=$outerSenderId reason=${err.message}")
            return
        }
        activeMacId = decoded.senderId
        val trustedMac = crypto.isTrustedMac(decoded.senderId)
        _state.value = _state.value.copy(
            connectedMacName = trustedMac?.deviceName ?: decoded.senderId,
            activeTransport = if (viaRemote) "webrtc_direct" else _state.value.activeTransport,
            authState = "authenticated",
            lastFailureCode = null,
        )

        val p = decoded.payload
        when (decoded.type) {
            "session.ping" -> {
                sendSignedToActiveMac(
                    "session.pong",
                    JSONObject().apply {
                        put("sentAt", p.optLong("sentAt", System.currentTimeMillis()))
                    },
                )
            }
            "session.revoke" -> {
                crypto.revokeMac(decoded.senderId)
                emergencyDisconnect()
            }
            "files.list_req" -> {
                val path = p.optString("path", "/")
                val query = p.optString("query", "").takeIf { it.isNotEmpty() }
                if (query == null) currentBrowseDir.set(path)
                val res = storageProvider.listDirectory(path, query)
                Log.i(TAG, "[FILES] list path=$path count=${res.optJSONArray("entries")?.length() ?: 0} androidMs=${res.optLong("elapsedMs", -1)}")
                sendSignedToActiveMac("files.list_res", res)
            }
            "files.thumbnail_req" -> {
                val path = p.optString("path", "")
                val reqDir = path.substringBeforeLast('/').ifEmpty { "/" }
                val activeDir = currentBrowseDir.get()
                if (activeDir == reqDir && thumbnailInFlight.add(path)) {
                    mediaIoScope.launch {
                        try {
                            if (currentBrowseDir.get() != reqDir) return@launch
                            val thumb = storageProvider.generateFileThumbnail(path)
                            if (thumb != null && currentBrowseDir.get() == reqDir) {
                                sendSignedToActiveMac(
                                    "files.thumbnail_res",
                                    JSONObject()
                                        .put("path", path)
                                        .put("dataB64", thumb.first)
                                        .put("mimeType", thumb.second),
                                )
                            }
                        } finally {
                            thumbnailInFlight.remove(path)
                        }
                    }
                }
            }
            "files.preview_req" -> {
                val path = p.optString("path", "")
                mediaIoScope.launch {
                    sendSignedToActiveMac("files.preview_res", storageProvider.loadFilePreview(path))
                }
            }
            "files.stream_req" -> {
                val path = p.optString("path", "")
                val reqId = p.optString("reqId", "")
                val offset = p.optLong("offset", 0L)
                val length = p.optInt("length", 256 * 1024)
                mediaIoScope.launch {
                    val res = storageProvider.readFileStreamChunk(path, offset, length, reqId)
                    Log.i(TAG, "[STREAM] reqId=$reqId path=$path offset=$offset len=${res.optInt("length", 0)} total=${res.optLong("totalBytes", 0)} ok=${res.optBoolean("ok", false)}")
                    sendSignedToActiveMac("files.stream_res", res)
                }
            }
            "files.stream_token_req" -> {
                val path = p.optString("path", "")
                val reqId = p.optString("reqId", "")
                mediaIoScope.launch {
                    val started = directMediaServer.startIfNeeded()
                    val desc = if (started) storageProvider.openMediaStreamDescriptor(path) else null
                    val res = if (desc != null) {
                        val token = directMediaServer.issueToken(path)
                        JSONObject()
                            .put("ok", true)
                            .put("reqId", reqId)
                            .put("path", path)
                            .put("httpPort", directMediaServer.port)
                            .put("streamToken", token)
                            .put("totalBytes", desc.totalBytes)
                            .put("mimeType", desc.mimeType)
                    } else {
                        JSONObject()
                            .put("ok", false)
                            .put("reqId", reqId)
                            .put("path", path)
                            .put("error", if (!started) "HTTP media server unavailable" else "File not found")
                    }
                    sendSignedToActiveMac("files.stream_token_res", res)
                }
            }
            "files.mkdir_req" -> {
                val path = p.optString("path", "")
                val ok = storageProvider.createDirectory(path)
                if (ok) {
                    val parent = PathSanitizer.sanitizeRemotePath(path)?.substringBeforeLast('/')?.ifEmpty { "/" } ?: "/"
                    sendSignedToActiveMac("files.list_res", storageProvider.listDirectory(parent))
                }
            }
            "files.rename_req" -> {
                val path = p.optString("path", "")
                val newName = p.optString("newName", "")
                if (storageProvider.renamePath(path, newName)) {
                    val parent = PathSanitizer.sanitizeRemotePath(path)?.substringBeforeLast('/')?.ifEmpty { "/" } ?: "/"
                    sendSignedToActiveMac("files.list_res", storageProvider.listDirectory(parent))
                }
            }
            "files.delete_req" -> {
                val path = p.optString("path", "")
                if (storageProvider.deletePath(path)) {
                    val parent = PathSanitizer.sanitizeRemotePath(path)?.substringBeforeLast('/')?.ifEmpty { "/" } ?: "/"
                    sendSignedToActiveMac("files.list_res", storageProvider.listDirectory(parent))
                }
            }
            "files.transfer_control" -> {
                val transferId = p.optString("transferId", "")
                val action = p.optString("action", "")
                if (transferId.isNotEmpty()) {
                    transferControlState[transferId] = action
                }
            }
            "files.transfer_init" -> {
                val direction = p.optString("direction", "download")
                val transferId = p.optString("transferId", "")
                val fileName = p.optString("fileName", "file.bin")
                val remotePath = p.optString("remotePath", "")
                val startOffset = p.optLong("offset", 0L)
                if (direction == "download") {
                    transferControlState[transferId] = "active"
                    val result = storageProvider.streamFileForDownload(
                        remotePathOrUri = remotePath,
                        startOffset = startOffset,
                        chunkBytes = if (viaRemote) ProtocolConstants.MAX_WEBRTC_CHUNK_BYTES else ProtocolConstants.MAX_FILE_CHUNK_BYTES,
                        shouldContinue = {
                            transferControlState[transferId] != "cancelled" &&
                                transferControlState[transferId] != "paused"
                        },
                    ) { offset, total, dataB64 ->
                        sendSignedToActiveMac(
                            "files.transfer_chunk",
                            JSONObject().apply {
                                put("transferId", transferId)
                                put("fileName", fileName)
                                put("offset", offset)
                                put("totalBytes", total)
                                put("dataB64", dataB64)
                            },
                        )
                    }
                    if (result != null) {
                        transferControlState.remove(transferId)
                        sendSignedToActiveMac(
                            "files.transfer_complete",
                            JSONObject().apply {
                                put("transferId", transferId)
                                put("totalBytes", result.first)
                                put("sha256", result.second)
                            },
                        )
                    } else if (
                        transferControlState[transferId] != "paused" &&
                        transferControlState[transferId] != "cancelled"
                    ) {
                        transferControlState.remove(transferId)
                        sendSignedToActiveMac(
                            "files.op_res",
                            JSONObject().apply {
                                put("transferId", transferId)
                                put("verified", false)
                                put("error", "Remote file unreadable or missing ($remotePath)")
                            },
                        )
                    }
                } else if (direction == "upload") {
                    pendingUploads[transferId] = remotePath
                }
            }
            "files.transfer_chunk" -> {
                val transferId = p.optString("transferId", "")
                val remotePath = pendingUploads[transferId] ?: return
                val offset = p.optLong("offset", 0L)
                val dataB64 = p.optString("dataB64", "")
                storageProvider.writeUploadChunk(remotePath, offset, dataB64, truncateFirst = offset == 0L)
            }
            "files.transfer_complete" -> {
                val transferId = p.optString("transferId", "")
                val expectedSha = p.optString("sha256", "")
                val remotePath = pendingUploads.remove(transferId) ?: return
                val (ok, actual) = storageProvider.verifyFileSha256(remotePath, expectedSha)
                sendSignedToActiveMac(
                    "files.op_res",
                    JSONObject().apply {
                        put("transferId", transferId)
                        put("verified", ok)
                        put("sha256", actual)
                    },
                )
            }
            "media.gallery_req" -> {
                val limit = p.optInt("limit", 80).coerceIn(1, 200)
                val items = storageProvider.queryMediaGallery(limit)
                sendSignedToActiveMac("media.gallery_res", JSONObject().put("items", items))
            }
            "media.preview_req" -> {
                val mediaId = p.optString("mediaId", "")
                val contentUri = p.optString("contentUri", "")
                val mediaType = p.optString("mediaType", "image")
                val preview = storageProvider.loadPreviewDataB64(contentUri, mediaType)
                if (preview != null) {
                    sendSignedToActiveMac(
                        "media.preview_res",
                        JSONObject().apply {
                            put("mediaId", mediaId)
                            put("dataB64", preview.first)
                            put("mimeType", preview.second)
                        },
                    )
                }
            }
            "notifications.snapshot" -> {
                val items = BridgeNotificationListener.instance?.getSnapshotArray() ?: org.json.JSONArray()
                sendSignedToActiveMac("notifications.snapshot", JSONObject().put("items", items))
            }
            "notifications.dismiss_req" -> {
                val key = p.optString("key", "")
                if (key.isNotEmpty()) BridgeNotificationListener.instance?.dismissByKey(key)
            }
            "clipboard.sync" -> {
                val text = p.optString("text", "")
                val sensitive = p.optBoolean("isSensitive", false)
                if (text.isNotEmpty()) clipboardSync.applyRemoteClipboard(text, sensitive)
            }
            "contacts.list_req" -> {
                val syncId = p.optString("syncId", "").ifEmpty { java.util.UUID.randomUUID().toString() }
                mediaIoScope.launch {
                    val result = commsProvider.queryAllContacts()
                    if (result.permissionDenied || result.error != null) {
                        sendSignedToActiveMac(
                            "contacts.list_res",
                            JSONObject().apply {
                                put("syncId", syncId)
                                put("batchIndex", 0)
                                put("totalBatches", 1)
                                put("totalContacts", 0)
                                put("totalRawContacts", 0)
                                put("isComplete", true)
                                put("permissionDenied", result.permissionDenied)
                                put("error", result.error ?: "Contacts permission required")
                                put("contacts", org.json.JSONArray())
                                put("accounts", org.json.JSONArray())
                            },
                        )
                        return@launch
                    }
                    val all = result.contacts
                    val batchSize = 80
                    val totalBatches = maxOf(1, (all.size + batchSize - 1) / batchSize)
                    Log.i(TAG, "[CONTACTS] syncId=$syncId totalContacts=${all.size} rawContacts=${result.totalRawContacts} batches=$totalBatches")
                    for (batchIdx in 0 until totalBatches) {
                        val fromIdx = batchIdx * batchSize
                        val toIdx = minOf(all.size, fromIdx + batchSize)
                        val arr = org.json.JSONArray()
                        for (i in fromIdx until toIdx) arr.put(all[i])
                        sendSignedToActiveMac(
                            "contacts.list_res",
                            JSONObject().apply {
                                put("syncId", syncId)
                                put("batchIndex", batchIdx)
                                put("totalBatches", totalBatches)
                                put("totalContacts", all.size)
                                put("totalRawContacts", result.totalRawContacts)
                                put("isComplete", batchIdx == totalBatches - 1)
                                if (batchIdx == 0) put("accounts", result.accounts)
                                put("contacts", arr)
                            },
                        )
                    }
                }
            }
            "calls.logs_req" -> {
                sendSignedToActiveMac(
                    "calls.logs_res",
                    JSONObject().put("logs", commsProvider.queryCallLogs()),
                )
            }
            "calls.status_req" -> {
                emitCurrentCallStatus()
            }
            "calls.audio_bridge_req" -> {
                val action = p.optString("action", "stop")
                val mode = p.optString("mode", "passive")
                val token = p.optString("token", "")
                val port = p.optInt("port", 28199)
                val confirmUplink = p.optBoolean("confirmUplink", false)
                val res = when (action) {
                    "start" -> callAudioBridge.start(port = port, token = token, mode = mode, confirmUplink = confirmUplink)
                    "mute" -> { callAudioBridge.setMuted(true); JSONObject().put("ok", true) }
                    "unmute" -> { callAudioBridge.setMuted(false); JSONObject().put("ok", true) }
                    else -> { callAudioBridge.stop("user_stopped"); JSONObject().put("ok", true) }
                }
                sendSignedToActiveMac("calls.audio_bridge_res", res)
            }
            "calls.audio_frame" -> {
                callAudioBridge.pushUplinkFrame(
                    seq = p.optInt("seq", 0),
                    tsMs = p.optLong("tsMs", 0L),
                    pcmB64 = p.optString("pcmB64", ""),
                )
            }
            "calls.action_req" -> {
                val actionType = p.optString("type")
                val num = p.optString("number", "")
                val route = p.optString("route", "earpiece")
                val inCall = BridgeInCallService.instance
                val actionRes: Result<Unit> = when (actionType) {
                    "dial" -> commsProvider.placeCall(num).also {
                        if (it.isSuccess && inCall == null) {
                            fallbackCallId = "dial-${System.currentTimeMillis()}"
                            fallbackCallNumber = num
                            fallbackContactName = commsProvider.lookupContactName(num)
                            fallbackCallState = "dialing"
                            fallbackStartedAt = System.currentTimeMillis()
                            emitCurrentCallStatus()
                        }
                    }
                    "answer" -> if (inCall != null) { inCall.answer(); Result.success(Unit) }
                        else commsProvider.acceptIncomingCallFallback()
                    "reject" -> if (inCall != null) { inCall.reject(); Result.success(Unit) }
                        else commsProvider.endOrRejectCallFallback()
                    "end" -> if (inCall != null) { inCall.end(); Result.success(Unit) }
                        else commsProvider.endOrRejectCallFallback()
                    "mute" -> {
                        fallbackMuted = true
                        if (inCall != null) { inCall.setMuteState(true); Result.success(Unit) }
                        else commsProvider.setMicMuteFallback(true)
                    }
                    "unmute" -> {
                        fallbackMuted = false
                        if (inCall != null) { inCall.setMuteState(false); Result.success(Unit) }
                        else commsProvider.setMicMuteFallback(false)
                    }
                    "audio_route" -> {
                        fallbackRoute = route
                        if (inCall != null) { inCall.selectRoute(route); Result.success(Unit) }
                        else commsProvider.setAudioRouteFallback(route)
                    }
                    "voip_start" -> {
                        if (mirrorManager.startVoipAudio()) Result.success(Unit)
                        else Result.failure(IllegalStateException("WebRTC peer not active or RECORD_AUDIO denied"))
                    }
                    "voip_stop" -> {
                        mirrorManager.stopVoipAudio()
                        Result.success(Unit)
                    }
                    else -> Result.failure(IllegalArgumentException("Unsupported call action: $actionType"))
                }
                if (inCall == null && (actionType == "mute" || actionType == "unmute" || actionType == "audio_route")) {
                    emitCurrentCallStatus()
                }
                sendSignedToActiveMac(
                    "calls.action_res",
                    JSONObject().apply {
                        put("action", actionType)
                        put("ok", actionRes.isSuccess)
                        put("source", if (inCall != null) "incall_service" else "telecom_fallback")
                        actionRes.exceptionOrNull()?.message?.let { put("error", it) }
                    },
                )
            }
            "session.turn_config" -> {
                val cfg = CustomTurnConfig(
                    urls = p.optString("urls", ""),
                    username = p.optString("username", ""),
                    credential = p.optString("credential", ""),
                )
                saveCustomTurnConfig(cfg)
                _state.value = _state.value.copy(
                    lastStatusNote = if (cfg.isConfigured()) "Custom TURN server synced from Mac (local only)" else "Cleared custom TURN server",
                )
            }
            "rtc.ice_restart" -> {
                mirrorManager.requestIceRestart()
            }
            "sms.threads_req" -> {
                sendSignedToActiveMac(
                    "sms.threads_res",
                    JSONObject().put("threads", commsProvider.querySmsThreads()),
                )
            }
            "sms.messages_req" -> {
                val threadId = p.optString("threadId", "")
                sendSignedToActiveMac(
                    "sms.messages_res",
                    JSONObject().apply {
                        put("threadId", threadId)
                        put("messages", commsProvider.querySmsMessages(threadId))
                    },
                )
            }
            "sms.send_req" -> {
                val addr = p.optString("address", "")
                val body = p.optString("body", "")
                val res = commsProvider.sendSms(addr, body)
                sendSignedToActiveMac(
                    "sms.send_res",
                    JSONObject().apply {
                        put("ok", res.isSuccess)
                        res.exceptionOrNull()?.message?.let { put("error", it) }
                    },
                )
            }
            "mirror.start_req" -> {
                // MediaProjection requires explicit user consent dialog on Android
                val maxSize = p.optInt("maxSize", 1080)
                val maxFps = p.optInt("maxFps", 30)
                val bitRateBps = p.optInt("bitRateBps", 6_000_000)
                val streamMode = p.optString("streamMode", "auto")
                val intent = Intent(this, MainActivity::class.java).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                    putExtra("request_media_projection", true)
                    putExtra("mirror_max_size", maxSize)
                    putExtra("mirror_max_fps", maxFps)
                    putExtra("mirror_bitrate_bps", bitRateBps)
                    putExtra("mirror_stream_mode", streamMode)
                }
                startActivity(intent)
            }
            "mirror.stop_req" -> {
                h264Streamer.stop("Stopped by Mac")
                mirrorManager.stopScreenCapture()
            }
            "mirror.keyframe_req" -> {
                h264Streamer.resendCodecConfig()
            }
            "rtc.offer" -> {
                mirrorManager.startPeerConnection(null)
                mirrorManager.handleRemoteOffer(p.optString("sdp"))
            }
            "rtc.answer" -> {
                mirrorManager.handleRemoteAnswer(p.optString("sdp"))
            }
            "rtc.ice_candidate" -> {
                p.optJSONObject("candidate")?.let { mirrorManager.addRemoteIceCandidate(it) }
            }
            "mirror.input_event" -> {
                if (_state.value.authState == "authenticated" && p.optString("kind") == "nav") {
                    BridgeAccessibilityService.remoteSessionAuthorized = true
                }
                val handled = BridgeAccessibilityService.instance?.handleRemoteInput(p) == true
                if (!handled && BridgeAccessibilityService.instance == null) {
                    sendSignedToActiveMac(
                        "mirror.status",
                        JSONObject().apply {
                            put("running", h264Streamer.isRunning())
                            put("accessibilityEnabled", false)
                            put("note", "Enable BridgeOS Accessibility Service on Android for touch/keyboard control.")
                        },
                    )
                }
            }
        }
    }

    private val pendingUploads = java.util.concurrent.ConcurrentHashMap<String, String>()
    private val transferControlState = java.util.concurrent.ConcurrentHashMap<String, String>()

    fun sendSignedToActiveMac(type: String, payload: JSONObject) {
        val myId = crypto.getOrCreateIdentity()
        val msg = ProtocolCodec.createSignedEnvelope(
            crypto = crypto,
            type = type,
            senderId = myId.deviceId,
            targetId = activeMacId,
            payload = payload,
        )
        if (state.value.activeTransport.startsWith("webrtc") && mirrorManager.isDataChannelOpen()) {
            if (mirrorManager.sendDataChannelText(msg)) return
        }
        val localSock = activeClientSocket
        if (localSock != null && localSock.isOpen) {
            try {
                localSock.send(msg)
                return
            } catch (_: Exception) {
            }
        }
        mirrorManager.sendDataChannelText(msg)
    }

    private fun collectTelemetry(): JSONObject {
        val batIntent = registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        val level = batIntent?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
        val scale = batIntent?.getIntExtra(BatteryManager.EXTRA_SCALE, 100) ?: 100
        val pct = if (level >= 0 && scale > 0) (level * 100) / scale else 0
        val status = batIntent?.getIntExtra(BatteryManager.EXTRA_STATUS, -1) ?: -1
        val charging = status == BatteryManager.BATTERY_STATUS_CHARGING || status == BatteryManager.BATTERY_STATUS_FULL

        val stat = StatFs(Environment.getExternalStorageDirectory().path)
        val totalBytes = stat.totalBytes
        val freeBytes = stat.availableBytes
        val usedBytes = (totalBytes - freeBytes).coerceAtLeast(0L)

        val caps = connectivityManager.getNetworkCapabilities(connectivityManager.activeNetwork)
        val netType = when {
            caps?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true -> "wifi"
            caps?.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) == true -> "cellular"
            caps?.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) == true -> "ethernet"
            else -> "unknown"
        }

        return JSONObject().apply {
            put("batteryPercent", pct)
            put("isCharging", charging)
            put("storageTotalBytes", totalBytes)
            put("storageUsedBytes", usedBytes)
            put("storageFreeBytes", freeBytes)
            put("networkType", netType)
            getWifiIpAddress()?.let { put("ipAddress", it) }
            put("activeTransport", _state.value.activeTransport)
            put("accessibilityEnabled", BridgeAccessibilityService.instance != null)
            put("dialerRoleHeld", commsProvider.isDefaultDialer())
            put("updatedAt", System.currentTimeMillis())
        }
    }

    private fun emitCurrentCallStatus() {
        val inCallJson = BridgeInCallService.instance?.currentStatusSnapshot()
        if (inCallJson != null) {
            sendSignedToActiveMac("calls.status", inCallJson)
            return
        }
        val probe = commsProvider.probeCellularCallAudioSupport()
        val dialerHeld = commsProvider.isDefaultDialer()
        val statusJson = JSONObject().apply {
            put("callId", fallbackCallId.ifEmpty { "idle" })
            put("number", fallbackCallNumber)
            fallbackContactName?.let { put("contactName", it) }
            put("state", fallbackCallState)
            put("isMuted", fallbackMuted)
            put("audioRoute", fallbackRoute)
            put("startedAt", if (fallbackStartedAt > 0L) fallbackStartedAt else System.currentTimeMillis())
            fallbackConnectedAt?.let { put("connectedAt", it) }
            put("dialerRoleHeld", dialerHeld)
            put("capabilitySource", "telecom_fallback")
            put("cellularAudioSupportedOnMac", false)
            put("cellularAudioNote", probe.note)
        }
        sendSignedToActiveMac("calls.status", statusJson)
    }

    private fun updateLanIpState() {
        _state.value = _state.value.copy(lanIp = getWifiIpAddress())
    }

    private fun getWifiIpAddress(): String? {
        return try {
            @Suppress("DEPRECATION")
            val wm = applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
            val ip = wm.connectionInfo.ipAddress
            if (ip == 0) null
            else "${ip and 0xff}.${ip shr 8 and 0xff}.${ip shr 16 and 0xff}.${ip shr 24 and 0xff}"
        } catch (_: Exception) {
            null
        }
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(NotificationManager::class.java)
            val ch = NotificationChannel(
                CHANNEL_ID,
                "BridgeOS Connection Service",
                NotificationManager.IMPORTANCE_LOW,
            )
            nm.createNotificationChannel(ch)
        }
    }

    private fun buildNotification(text: String): Notification {
        val openIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE,
        )
        val stopIntent = PendingIntent.getService(
            this,
            1,
            Intent(this, BridgeServerService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_IMMUTABLE,
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("BridgeOS Active")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.stat_sys_data_bluetooth)
            .setContentIntent(openIntent)
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Disconnect", stopIntent)
            .setOngoing(true)
            .build()
    }

    private fun updateNotification(text: String) {
        val nm = getSystemService(NotificationManager::class.java)
        nm.notify(NOTIFICATION_ID, buildNotification(text))
    }
}
