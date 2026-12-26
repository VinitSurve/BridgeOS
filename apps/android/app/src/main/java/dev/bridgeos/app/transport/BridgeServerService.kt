package dev.bridgeos.app.transport

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.wifi.WifiManager
import android.os.BatteryManager
import android.os.Binder
import android.os.Build
import android.os.Environment
import android.os.IBinder
import android.os.StatFs
import androidx.core.app.NotificationCompat
import dev.bridgeos.app.clipboard.ClipboardSyncManager
import dev.bridgeos.app.comms.BridgeInCallService
import dev.bridgeos.app.comms.ContactsSmsProvider
import dev.bridgeos.app.crypto.CryptoManager
import dev.bridgeos.app.crypto.CryptoUtils
import dev.bridgeos.app.crypto.PairedMacRecord
import dev.bridgeos.app.crypto.ReplayGuard
import dev.bridgeos.app.mirror.BridgeAccessibilityService
import dev.bridgeos.app.mirror.RemoteMirrorManager
import dev.bridgeos.app.notifications.BridgeNotificationListener
import dev.bridgeos.app.protocol.PathSanitizer
import dev.bridgeos.app.protocol.ProtocolCodec
import dev.bridgeos.app.protocol.ProtocolConstants
import dev.bridgeos.app.storage.StorageMediaProvider
import dev.bridgeos.app.ui.MainActivity
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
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
import java.util.concurrent.TimeUnit

data class BridgeRuntimeState(
    val running: Boolean = false,
    val activeTransport: String = "disconnected",
    val connectedMacName: String? = null,
    val lanIp: String? = null,
    val lastStatusNote: String = "Idle",
    val cellularAudioNote: String = "Not tested yet",
)

class BridgeServerService : Service() {

    companion object {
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

    lateinit var crypto: CryptoManager
        private set
    lateinit var storageProvider: StorageMediaProvider
        private set
    lateinit var commsProvider: ContactsSmsProvider
        private set
    lateinit var clipboardSync: ClipboardSyncManager
        private set
    lateinit var mirrorManager: RemoteMirrorManager
        private set

    private val replayGuard = ReplayGuard()
    private val httpClient = OkHttpClient.Builder()
        .pingInterval(20, TimeUnit.SECONDS)
        .build()

    private val _state = MutableStateFlow(BridgeRuntimeState())
    val state: StateFlow<BridgeRuntimeState> = _state

    private var wsServer: BridgeWsServer? = null
    private var activeClientSocket: org.java_websocket.WebSocket? = null
    private var pairingSocket: WebSocket? = null
    private var signalingSocket: WebSocket? = null
    private var activeMacId: String? = null
    private var signalingUrl: String = ""
    private var telemetryJob: Job? = null
    private var discoveryJob: Job? = null

    private val connectivityManager by lazy {
        getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
    }

    private val networkCallback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            updateLanIpState()
            if (signalingUrl.isNotEmpty() && activeMacId != null && signalingSocket == null) {
                connectRemoteSignaling(signalingUrl)
            }
        }

        override fun onLost(network: Network) {
            updateLanIpState()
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
                sendSignalRelay(kind, payload)
            },
            onDataChannelMessage = { raw ->
                scope.launch { handleInboundJson(raw, viaRemote = true) }
            },
            onMirrorStateChanged = { running, note ->
                sendSignedToActiveMac(
                    "mirror.status",
                    JSONObject().apply {
                        put("running", running)
                        put("note", note)
                    },
                )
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

        BridgeInCallService.onCallStatusChanged = { statusJson ->
            sendSignedToActiveMac("calls.status", statusJson)
        }

        createNotificationChannel()
        startForeground(NOTIFICATION_ID, buildNotification("Ready on port $WS_PORT"))
        startLocalServerAndDiscovery()
        clipboardSync.start()
        try {
            connectivityManager.registerDefaultNetworkCallback(networkCallback)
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
        clipboardSync.stop()
        mirrorManager.closeAll()
        telemetryJob?.cancel()
        discoveryJob?.cancel()
        try {
            wsServer?.stop(500)
        } catch (_: Exception) {
        }
        signalingSocket?.close(1000, "Service stopped")
        pairingSocket?.close(1000, "Service stopped")
        scope.cancel()
    }

    fun emergencyDisconnect() {
        BridgeAccessibilityService.remoteSessionAuthorized = false
        mirrorManager.closeAll()
        activeClientSocket?.close()
        activeClientSocket = null
        signalingSocket?.close(1000, "Emergency disconnect")
        signalingSocket = null
        _state.value = _state.value.copy(
            activeTransport = "disconnected",
            connectedMacName = null,
            lastStatusNote = "Emergency disconnect triggered",
        )
    }

    fun pairWithQrOffer(rawQrJson: String, onResult: (Boolean, String) -> Unit) {
        scope.launch {
            try {
                val qr = JSONObject(rawQrJson)
                val macId = qr.getString("deviceId")
                val macName = qr.getString("deviceName")
                val macPub = qr.getString("publicKeySpkiB64")
                val expiresAt = qr.getLong("expiresAt")
                if (System.currentTimeMillis() > expiresAt) {
                    onResult(false, "QR pairing offer has expired. Generate a fresh QR on Mac.")
                    return@launch
                }

                val eph = qr.getString("ephemeralPubKeyB64")
                val challenge = qr.getString("challengeNonce")
                val endpoints = qr.getJSONArray("lanEndpoints")
                val sigUrl = qr.optString("signalingUrl", "").takeIf { it.isNotEmpty() }
                val qrSig = qr.optString("signatureB64", "")
                val sigObj = JSONObject().apply {
                    put("v", 1)
                    put("deviceId", macId)
                    put("deviceName", macName)
                    put("platform", qr.getString("platform"))
                    put("publicKeySpkiB64", macPub)
                    put("ephemeralPubKeyB64", eph)
                    put("challengeNonce", challenge)
                    put("expiresAt", expiresAt)
                    put("lanEndpoints", endpoints)
                    if (sigUrl != null) put("signalingUrl", sigUrl)
                }
                val sigInput = CryptoUtils.canonicalJson(sigObj)
                if (qrSig.isEmpty() || !crypto.verifySignature(macPub, sigInput.toByteArray(Charsets.UTF_8), qrSig)) {
                    onResult(false, "QR signature verification failed. Rejecting untrusted pairing offer.")
                    return@launch
                }
                val fp = CryptoUtils.computeFingerprint(
                    android.util.Base64.decode(macPub, android.util.Base64.DEFAULT),
                )
                val firstEndpoint = if (endpoints.length() > 0) endpoints.getJSONObject(0) else null
                val host = firstEndpoint?.optString("host") ?: "127.0.0.1"
                val port = firstEndpoint?.optInt("port", 28184) ?: 28184

                crypto.upsertPairedMac(
                    PairedMacRecord(
                        deviceId = macId,
                        deviceName = macName,
                        publicKeySpkiB64 = macPub,
                        fingerprint = fp,
                        pairedAt = System.currentTimeMillis(),
                        revoked = false,
                        lastHost = host,
                        lastPort = port,
                        signalingUrl = sigUrl,
                    ),
                )

                val myId = crypto.getOrCreateIdentity()
                val acceptMsg = ProtocolCodec.createSignedEnvelope(
                    crypto = crypto,
                    type = "pair.accept",
                    senderId = myId.deviceId,
                    targetId = macId,
                    payload = JSONObject().apply {
                        put("deviceName", myId.deviceName)
                        put("model", myId.model)
                        put("osVersion", myId.osVersion)
                        put("publicKeySpkiB64", myId.publicKeySpkiB64)
                        put("fingerprint", myId.fingerprint)
                        put("challengeNonce", challenge)
                    },
                )

                // Connect to Mac pairing port (try LAN IP, and fallback to USB reverse 127.0.0.1:28184)
                val targetUrls = listOf("ws://$host:$port", "ws://127.0.0.1:28184")
                var sent = false
                for (url in targetUrls) {
                    if (sendOneShotPairingMessage(url, acceptMsg)) {
                        sent = true
                        break
                    }
                }
                if (sigUrl != null) {
                    signalingUrl = sigUrl
                    connectRemoteSignaling(sigUrl, macId)
                }

                _state.value = _state.value.copy(
                    connectedMacName = macName,
                    lastStatusNote = if (sent) "Paired with $macName" else "Saved $macName (waiting for USB/LAN connect)",
                )
                onResult(true, "Paired with $macName ($fp)")
            } catch (e: Exception) {
                onResult(false, "Invalid QR payload: ${e.message}")
            }
        }
    }

    private fun sendOneShotPairingMessage(wsUrl: String, message: String): Boolean {
        return try {
            var delivered = false
            val latch = java.util.concurrent.CountDownLatch(1)
            val req = Request.Builder().url(wsUrl).build()
            pairingSocket = httpClient.newWebSocket(
                req,
                object : WebSocketListener() {
                    override fun onOpen(webSocket: WebSocket, response: Response) {
                        delivered = webSocket.send(message)
                        latch.countDown()
                    }

                    override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                        latch.countDown()
                    }
                },
            )
            latch.await(3, TimeUnit.SECONDS)
            delivered
        } catch (_: Exception) {
            false
        }
    }

    fun connectRemoteSignaling(workerBaseUrl: String, peerMacId: String? = null) {
        val base = workerBaseUrl.trim().removeSuffix("/")
        if (base.isEmpty()) return
        signalingUrl = base
        val targetMac = peerMacId ?: crypto.listPairedMacs().firstOrNull { !it.revoked }?.deviceId ?: return
        activeMacId = targetMac
        val myId = crypto.getOrCreateIdentity()
        val roomId = CryptoUtils.sha256Hex(
            listOf(myId.deviceId, targetMac).sorted().joinToString(":").toByteArray(Charsets.UTF_8),
        ).take(32)

        scope.launch {
            val iceConfig = try {
                val resp = httpClient.newCall(Request.Builder().url("$base/ice-config").build()).execute()
                resp.body?.string()?.let { JSONObject(it) }
            } catch (_: Exception) {
                null
            }
            mirrorManager.startPeerConnection(iceConfig)

            val wsUrl = base.replaceFirst("http", "ws") + "/rooms/$roomId/ws"
            val req = Request.Builder().url(wsUrl).build()
            signalingSocket?.close(1000, "Reconnect")
            signalingSocket = httpClient.newWebSocket(
                req,
                object : WebSocketListener() {
                    override fun onOpen(webSocket: WebSocket, response: Response) {
                        val reg = buildWorkerSignal("register", null, JSONObject().put("role", "phone"), includePubKey = true)
                        webSocket.send(reg)
                        _state.value = _state.value.copy(
                            activeTransport = "webrtc_signaling",
                            lastStatusNote = "Registered on Cloudflare signaling room",
                        )
                    }

                    override fun onMessage(webSocket: WebSocket, text: String) {
                        val obj = JSONObject(text)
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
                        if (msgType == "relayed") {
                            val payload = obj.optJSONObject("payload") ?: return
                            when (payload.optString("kind")) {
                                "rtc.offer" -> mirrorManager.handleRemoteOffer(payload.optString("sdp"))
                                "rtc.answer" -> mirrorManager.handleRemoteAnswer(payload.optString("sdp"))
                                "rtc.ice_candidate" -> payload.optJSONObject("candidate")?.let {
                                    mirrorManager.addRemoteIceCandidate(it)
                                }
                            }
                        }
                    }

                    override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                        signalingSocket = null
                        _state.value = _state.value.copy(
                            lastStatusNote = "Signaling disconnected: ${t.message}",
                        )
                    }
                },
            )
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
        resultData: Intent,
        width: Int = 720,
        height: Int = 1600,
        fps: Int = 30,
        bitRateBps: Int = 4_000_000,
    ) {
        mirrorManager.startScreenCapture(resultData, width, height, fps, bitRateBps)
    }

    private fun startLocalServerAndDiscovery() {
        wsServer = BridgeWsServer(InetSocketAddress("0.0.0.0", WS_PORT)).apply {
            isReuseAddr = true
            start()
        }

        telemetryJob = scope.launch {
            while (isActive) {
                if (activeClientSocket != null || activeMacId != null) {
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
            activeClientSocket = conn
            val remoteIp = conn.remoteSocketAddress?.address?.hostAddress ?: ""
            val mode = if (remoteIp == "127.0.0.1" || remoteIp == "::1") "usb" else "lan"
            _state.value = _state.value.copy(
                activeTransport = mode,
                lastStatusNote = "Mac connected via ${mode.uppercase()}",
            )
            updateNotification("Connected via ${mode.uppercase()}")
        }

        override fun onClose(conn: org.java_websocket.WebSocket?, code: Int, reason: String?, remote: Boolean) {
            if (activeClientSocket == conn) {
                activeClientSocket = null
                _state.value = _state.value.copy(
                    activeTransport = "disconnected",
                    lastStatusNote = "Mac disconnected",
                )
                updateNotification("Ready on port $WS_PORT")
            }
        }

        override fun onMessage(conn: org.java_websocket.WebSocket, message: String) {
            scope.launch { handleInboundJson(message, viaRemote = false) }
        }

        override fun onError(conn: org.java_websocket.WebSocket?, ex: Exception?) {}
        override fun onStart() {}
    }

    private suspend fun handleInboundJson(rawJson: String, viaRemote: Boolean) {
        val decoded = ProtocolCodec.verifyAndDecode(rawJson, crypto, replayGuard).getOrElse {
            return
        }
        activeMacId = decoded.senderId
        val trustedMac = crypto.isTrustedMac(decoded.senderId)
        _state.value = _state.value.copy(
            connectedMacName = trustedMac?.deviceName ?: decoded.senderId,
            activeTransport = if (viaRemote) "webrtc_direct" else _state.value.activeTransport,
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
                val res = storageProvider.listDirectory(path, query)
                sendSignedToActiveMac("files.list_res", res)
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
                sendSignedToActiveMac(
                    "contacts.list_res",
                    JSONObject().put("contacts", commsProvider.queryContacts()),
                )
            }
            "calls.logs_req" -> {
                sendSignedToActiveMac(
                    "calls.logs_res",
                    JSONObject().put("logs", commsProvider.queryCallLogs()),
                )
            }
            "calls.action_req" -> {
                when (p.optString("type")) {
                    "dial" -> commsProvider.placeCall(p.optString("number", ""))
                    "answer" -> BridgeInCallService.instance?.answer()
                    "reject" -> BridgeInCallService.instance?.reject()
                    "end" -> BridgeInCallService.instance?.end()
                    "mute" -> BridgeInCallService.instance?.setMuteState(true)
                    "unmute" -> BridgeInCallService.instance?.setMuteState(false)
                    "audio_route" -> BridgeInCallService.instance?.selectRoute(p.optString("route", "earpiece"))
                }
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
                val maxSize = p.optInt("maxSize", 720)
                val maxFps = p.optInt("maxFps", 30)
                val bitRateBps = p.optInt("bitRateBps", 4_000_000)
                val intent = Intent(this, MainActivity::class.java).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                    putExtra("request_media_projection", true)
                    putExtra("mirror_max_size", maxSize)
                    putExtra("mirror_max_fps", maxFps)
                    putExtra("mirror_bitrate_bps", bitRateBps)
                }
                startActivity(intent)
            }
            "mirror.stop_req" -> {
                mirrorManager.stopScreenCapture()
            }
            "mirror.input_event" -> {
                BridgeAccessibilityService.instance?.handleRemoteInput(p)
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
            put("updatedAt", System.currentTimeMillis())
        }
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
