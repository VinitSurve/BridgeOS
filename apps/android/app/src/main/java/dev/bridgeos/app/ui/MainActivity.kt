package dev.bridgeos.app.ui

import android.Manifest
import android.app.Activity
import android.app.role.RoleManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.content.pm.PackageManager
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.IBinder
import android.os.PowerManager
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import dev.bridgeos.app.crypto.CryptoManager
import dev.bridgeos.app.mirror.BridgeAccessibilityService
import dev.bridgeos.app.notifications.BridgeNotificationListener
import dev.bridgeos.app.transport.BridgeRuntimeState
import dev.bridgeos.app.transport.BridgeServerService

class MainActivity : ComponentActivity() {

    private var bridgeService: BridgeServerService? by mutableStateOf(null)

    private val connection = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName?, service: IBinder?) {
            val binder = service as? BridgeServerService.LocalBinder
            bridgeService = binder?.getService()
        }

        override fun onServiceDisconnected(name: ComponentName?) {
            bridgeService = null
        }
    }

    private var pendingMaxSize: Int = 1080
    private var pendingMaxFps: Int = 30
    private var pendingBitRateBps: Int = 6_000_000
    private var pendingStreamMode: String = "auto"

    private val mediaProjectionLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) { res ->
        if (res.resultCode == Activity.RESULT_OK && res.data != null) {
            bridgeService?.startProjectionCapture(
                resultCode = res.resultCode,
                resultData = res.data!!,
                maxSize = pendingMaxSize,
                fps = pendingMaxFps,
                bitRateBps = pendingBitRateBps,
                streamMode = pendingStreamMode,
            )
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val svcIntent = Intent(this, BridgeServerService::class.java)
        ContextCompat.startForegroundService(this, svcIntent)
        bindService(svcIntent, connection, Context.BIND_AUTO_CREATE)

        handleProjectionIntent(intent)

        setContent {
            MaterialTheme {
                Surface(modifier = Modifier.fillMaxSize()) {
                    BridgeAndroidApp(
                        activity = this,
                        service = bridgeService,
                        onRequestMediaProjection = { requestMediaProjection() },
                    )
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleProjectionIntent(intent)
    }

    override fun onResume() {
        super.onResume()
        bridgeService?.clipboardSync?.pushCurrentClipboardIfChanged()
    }

    override fun onDestroy() {
        super.onDestroy()
        try {
            unbindService(connection)
        } catch (_: Exception) {
        }
    }

    private fun handleProjectionIntent(intent: Intent?) {
        if (intent?.getBooleanExtra("request_media_projection", false) == true) {
            pendingMaxSize = intent.getIntExtra("mirror_max_size", 1080)
            pendingMaxFps = intent.getIntExtra("mirror_max_fps", 30)
            pendingBitRateBps = intent.getIntExtra("mirror_bitrate_bps", 6_000_000)
            pendingStreamMode = intent.getStringExtra("mirror_stream_mode") ?: "auto"
            requestMediaProjection()
        }
    }

    private fun requestMediaProjection() {
        val mpm = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        mediaProjectionLauncher.launch(mpm.createScreenCaptureIntent())
    }
}

@Composable
fun BridgeAndroidApp(
    activity: Activity,
    service: BridgeServerService?,
    onRequestMediaProjection: () -> Unit,
) {
    val runtimeState by service?.state?.collectAsState()
        ?: remember { mutableStateOf(BridgeRuntimeState()) }
    val pendingUsbOffer by service?.pendingUsbPairOffer?.collectAsState()
        ?: remember { mutableStateOf(null) }
    val crypto = remember(activity) { CryptoManager(activity) }
    var identity by remember { mutableStateOf<dev.bridgeos.app.crypto.AndroidDeviceIdentity?>(null) }
    var pairedMacs by remember { mutableStateOf<List<dev.bridgeos.app.crypto.PairedMacRecord>>(emptyList()) }
    LaunchedEffect(crypto, runtimeState.connectedMacName, runtimeState.authState) {
        val loaded = withContext(Dispatchers.IO) {
            crypto.getOrCreateIdentity() to crypto.listPairedMacs()
        }
        identity = loaded.first
        pairedMacs = loaded.second
    }
    var manualQrInput by remember { mutableStateOf("") }
    var pairingFeedback by remember { mutableStateOf("") }
    var workerUrlInput by remember { mutableStateOf("https://bridgeos-signaling.survevinit56.workers.dev") }

    val qrLauncher = rememberLauncherForActivityResult(ScanContract()) { result ->
        val contents = result.contents
        if (contents != null) {
            service?.pairWithQrOffer(contents) { ok, msg ->
                activity.runOnUiThread {
                    pairingFeedback = msg
                    if (ok) pairedMacs = crypto.listPairedMacs()
                }
            }
        }
    }

    val launchQrScan = {
        val opts = ScanOptions().apply {
            setDesiredBarcodeFormats(ScanOptions.QR_CODE)
            setCaptureActivity(PortraitCaptureActivity::class.java)
            setPrompt("Align BridgeOS QR inside the box")
            setBeepEnabled(false)
            setOrientationLocked(true)
        }
        qrLauncher.launch(opts)
    }

    val cameraPermLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { granted ->
        if (granted) {
            launchQrScan()
        } else {
            pairingFeedback = "Camera permission is required to scan the Mac QR code."
        }
    }

    val permLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions(),
    ) { }

    val dialerRoleLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) { }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text("BridgeOS", style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold)
        Text(
            "Your Android phone. Your Mac. One connected experience.",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )

        Card(modifier = Modifier.fillMaxWidth()) {
            Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text("Connection & Device Identity", fontWeight = FontWeight.SemiBold)
                Text("Transport: ${runtimeState.activeTransport.uppercase()} · Auth: ${runtimeState.authState.uppercase()}")
                Text(runtimeState.lastStatusNote, style = MaterialTheme.typography.bodySmall)
                if (runtimeState.lastFailureCode != null) {
                    Text(
                        "Error Code: ${runtimeState.lastFailureCode}",
                        color = Color(0xFFDC2626),
                        fontWeight = FontWeight.Medium,
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
                Text("LAN IP: ${runtimeState.lanIp ?: "Unavailable"} · WS Port: ${BridgeServerService.WS_PORT}")
                Text(
                    "Fingerprint: ${identity?.fingerprint ?: "Loading..."}",
                    fontFamily = FontFamily.Monospace,
                    style = MaterialTheme.typography.bodySmall,
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(
                        onClick = {
                            if (ContextCompat.checkSelfPermission(activity, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                                launchQrScan()
                            } else {
                                cameraPermLauncher.launch(Manifest.permission.CAMERA)
                            }
                        },
                    ) {
                        Text("Scan Mac QR")
                    }
                    Button(
                        colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFDC2626)),
                        onClick = { service?.emergencyDisconnect() },
                    ) {
                        Text("Emergency Stop")
                    }
                }
                if (pairingFeedback.isNotEmpty()) {
                    Text(
                        pairingFeedback,
                        color = if (pairingFeedback.contains("Paired with")) MaterialTheme.colorScheme.primary else Color(0xFFDC2626),
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
            }
        }

        pendingUsbOffer?.let { offer ->
            Card(
                modifier = Modifier.fillMaxWidth(),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.primaryContainer),
            ) {
                Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text("Incoming USB/LAN Pairing Request [${offer.correlationId}]", fontWeight = FontWeight.Bold)
                    Text("${offer.macName} (${offer.model})")
                    Text(
                        "Fingerprint: ${offer.fingerprint}",
                        fontFamily = FontFamily.Monospace,
                        style = MaterialTheme.typography.bodySmall,
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(
                            onClick = {
                                service?.approvePendingUsbPairing { ok, msg ->
                                    activity.runOnUiThread {
                                        pairingFeedback = msg
                                        if (ok) pairedMacs = crypto.listPairedMacs()
                                    }
                                }
                            },
                        ) {
                            Text("Approve & Pair")
                        }
                        OutlinedButton(onClick = { service?.rejectPendingUsbPairing() }) {
                            Text("Reject")
                        }
                    }
                }
            }
        }

        Card(modifier = Modifier.fillMaxWidth()) {
            Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("Manual QR Offer / Remote Cloudflare Signaling", fontWeight = FontWeight.SemiBold)
                OutlinedTextField(
                    value = manualQrInput,
                    onValueChange = { manualQrInput = it },
                    label = { Text("Paste QR JSON (if camera unavailable)") },
                    modifier = Modifier.fillMaxWidth(),
                    maxLines = 3,
                )
                Button(
                    enabled = manualQrInput.isNotBlank(),
                    onClick = {
                        service?.pairWithQrOffer(manualQrInput) { _, msg ->
                            activity.runOnUiThread {
                                pairingFeedback = msg
                                pairedMacs = crypto.listPairedMacs()
                            }
                        }
                    },
                ) {
                    Text("Pair with JSON")
                }

                OutlinedTextField(
                    value = workerUrlInput,
                    onValueChange = { workerUrlInput = it },
                    label = { Text("Cloudflare Worker Signaling URL") },
                    placeholder = { Text("https://bridgeos-signaling.yourname.workers.dev") },
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedButton(
                    enabled = workerUrlInput.isNotBlank(),
                    onClick = { service?.connectRemoteSignaling(workerUrlInput) },
                ) {
                    Text("Connect Remote Signaling")
                }
            }
        }

        Card(modifier = Modifier.fillMaxWidth()) {
            Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("Permissions & System Integrations", fontWeight = FontWeight.SemiBold)
                Button(
                    onClick = {
                        val perms = mutableListOf(
                            Manifest.permission.CAMERA,
                            Manifest.permission.READ_CONTACTS,
                            Manifest.permission.READ_CALL_LOG,
                            Manifest.permission.READ_PHONE_STATE,
                            Manifest.permission.CALL_PHONE,
                            Manifest.permission.ANSWER_PHONE_CALLS,
                            Manifest.permission.READ_SMS,
                            Manifest.permission.SEND_SMS,
                            Manifest.permission.RECORD_AUDIO,
                        )
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                            perms.add(Manifest.permission.POST_NOTIFICATIONS)
                            perms.add(Manifest.permission.READ_MEDIA_IMAGES)
                            perms.add(Manifest.permission.READ_MEDIA_VIDEO)
                            perms.add(Manifest.permission.READ_MEDIA_AUDIO)
                        } else {
                            perms.add(Manifest.permission.READ_EXTERNAL_STORAGE)
                        }
                        permLauncher.launch(perms.toTypedArray())
                    },
                ) {
                    Text("Grant Runtime Permissions (Media, Contacts, SMS, Calls)")
                }

                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(
                        onClick = {
                            activity.startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
                        },
                    ) {
                        Text(
                            if (BridgeAccessibilityService.instance != null) "Remote Control ✓"
                            else "Enable Accessibility",
                        )
                    }
                    if (BridgeAccessibilityService.instance == null) {
                        OutlinedButton(
                            onClick = {
                                val appInfoIntent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                                    data = Uri.parse("package:${activity.packageName}")
                                }
                                activity.startActivity(appInfoIntent)
                            },
                        ) {
                            Text("App Info (MIUI Restricted)")
                        }
                    }
                }

                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(
                        onClick = {
                            activity.startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
                        },
                    ) {
                        Text(
                            if (BridgeNotificationListener.instance != null) "Notifications ✓"
                            else "Enable Notifications",
                        )
                    }
                    OutlinedButton(onClick = onRequestMediaProjection) {
                        Text("Approve Screen Capture")
                    }
                }

                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(
                        onClick = {
                            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                                val rm = activity.getSystemService(RoleManager::class.java)
                                if (rm != null && rm.isRoleAvailable(RoleManager.ROLE_DIALER)) {
                                    dialerRoleLauncher.launch(rm.createRequestRoleIntent(RoleManager.ROLE_DIALER))
                                }
                            }
                        },
                    ) {
                        Text("Set Default Dialer")
                    }
                }

                OutlinedButton(
                    onClick = {
                        val pm = activity.getSystemService(Context.POWER_SERVICE) as PowerManager
                        if (!pm.isIgnoringBatteryOptimizations(activity.packageName)) {
                            val i = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                                data = Uri.parse("package:${activity.packageName}")
                            }
                            activity.startActivity(i)
                        }
                    },
                ) {
                    Text("Disable MIUI/Android Battery Restrictions")
                }

                Text(
                    "Cellular Call Audio Probe: ${runtimeState.cellularAudioNote}",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }

        Card(
            modifier = Modifier.fillMaxWidth(),
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant),
        ) {
            Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text("Paired Macs (${pairedMacs.size})", fontWeight = FontWeight.SemiBold)
                if (pairedMacs.isEmpty()) {
                    Text("No paired Mac devices yet.", style = MaterialTheme.typography.bodySmall)
                } else {
                    pairedMacs.forEach { mac ->
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    mac.deviceName + if (mac.revoked) " (REVOKED)" else "",
                                    fontWeight = FontWeight.Medium,
                                )
                                Text(
                                    mac.fingerprint,
                                    fontFamily = FontFamily.Monospace,
                                    style = MaterialTheme.typography.bodySmall,
                                )
                            }
                            if (!mac.revoked) {
                                OutlinedButton(
                                    onClick = {
                                        crypto.revokeMac(mac.deviceId)
                                        pairedMacs = crypto.listPairedMacs()
                                    },
                                ) {
                                    Text("Revoke")
                                }
                            }
                        }
                    }
                }
            }
        }
        Spacer(modifier = Modifier.height(24.dp))
    }
}
