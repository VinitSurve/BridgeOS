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
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.AccessibilityNew
import androidx.compose.material.icons.rounded.BatteryChargingFull
import androidx.compose.material.icons.rounded.Call
import androidx.compose.material.icons.rounded.CastConnected
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.Cloud
import androidx.compose.material.icons.rounded.Computer
import androidx.compose.material.icons.rounded.Key
import androidx.compose.material.icons.rounded.LaptopMac
import androidx.compose.material.icons.rounded.Notifications
import androidx.compose.material.icons.rounded.QrCodeScanner
import androidx.compose.material.icons.rounded.Security
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material.icons.rounded.StopCircle
import androidx.compose.material.icons.rounded.VerifiedUser
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import dev.bridgeos.app.crypto.CryptoManager
import dev.bridgeos.app.mirror.BridgeAccessibilityService
import dev.bridgeos.app.notifications.BridgeNotificationListener
import dev.bridgeos.app.transport.BridgeRuntimeState
import dev.bridgeos.app.transport.BridgeServerService
import dev.bridgeos.app.ui.components.AppleDisclosureCard
import dev.bridgeos.app.ui.components.AppleDivider
import dev.bridgeos.app.ui.components.AppleGroupedCard
import dev.bridgeos.app.ui.components.AppleIntegrationRow
import dev.bridgeos.app.ui.components.AppleSectionTitle
import dev.bridgeos.app.ui.components.AppleSegmentedControl
import dev.bridgeos.app.ui.components.AppleStatusPill
import dev.bridgeos.app.ui.components.StatusTone
import dev.bridgeos.app.ui.theme.BridgeColors
import dev.bridgeos.app.ui.theme.BridgeTheme
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

class MainActivity : ComponentActivity() {

    private var bridgeService: BridgeServerService? by mutableStateOf(null)
    private var resumeTick by mutableIntStateOf(0)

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
        enableEdgeToEdge()

        val svcIntent = Intent(this, BridgeServerService::class.java)
        ContextCompat.startForegroundService(this, svcIntent)
        bindService(svcIntent, connection, Context.BIND_AUTO_CREATE)

        handleProjectionIntent(intent)

        setContent {
            BridgeTheme {
                Surface(
                    modifier = Modifier.fillMaxSize(),
                    color = MaterialTheme.colorScheme.background,
                ) {
                    BridgeAndroidApp(
                        activity = this,
                        service = bridgeService,
                        resumeTick = resumeTick,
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
        resumeTick++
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

private fun friendlyAndroidTransportLabel(transport: String): String = when (transport.lowercase()) {
    "usb" -> "USB Connected"
    "lan" -> "Wi-Fi Connected"
    "webrtc_direct", "webrtc_turn", "webrtc" -> "Remote Cloud"
    else -> "Ready"
}

@Composable
fun BridgeAndroidApp(
    activity: Activity,
    service: BridgeServerService?,
    resumeTick: Int = 0,
    onRequestMediaProjection: () -> Unit,
) {
    val isDark = isSystemInDarkTheme()
    val haptics = LocalHapticFeedback.current
    val blue = MaterialTheme.colorScheme.primary
    val green = if (isDark) BridgeColors.GreenDark else BridgeColors.GreenLight
    val red = MaterialTheme.colorScheme.error
    val separatorColor = if (isDark) BridgeColors.DarkSeparator else BridgeColors.LightSeparator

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

    var selectedTab by remember { mutableIntStateOf(0) }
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

    val isAuthConnected = runtimeState.authState.equals("authenticated", ignoreCase = true)

    Column(
        modifier = Modifier
            .fillMaxSize()
            .statusBarsPadding()
            .navigationBarsPadding()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 18.dp, vertical = 16.dp),
        verticalArrangement = Arrangement.spacedBy(18.dp),
    ) {
        // Large Title App Bar matching macOS BridgeOS Continuity Header
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = "BridgeOS",
                    style = MaterialTheme.typography.headlineLarge,
                    color = MaterialTheme.colorScheme.onBackground,
                )
                Text(
                    text = "Continuity companion for Mac",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(top = 2.dp),
                )
            }
            AppleStatusPill(
                label = if (isAuthConnected) friendlyAndroidTransportLabel(runtimeState.activeTransport) else "Standby",
                tone = if (isAuthConnected) StatusTone.POSITIVE else StatusTone.WARNING,
                showDot = true,
            )
        }

        // Urgent Incoming Pairing Approval Banner (Visible on any tab)
        pendingUsbOffer?.let { offer ->
            AppleGroupedCard {
                Column(
                    modifier = Modifier.padding(18.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Icon(Icons.Rounded.VerifiedUser, contentDescription = null, tint = blue, modifier = Modifier.size(24.dp))
                        Text(
                            text = "Pair with ${offer.macName}?",
                            style = MaterialTheme.typography.titleLarge,
                        )
                    }
                    Text(
                        text = "${offer.model} wants to connect securely with this phone.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Text(
                        text = offer.fingerprint,
                        fontFamily = FontFamily.Monospace,
                        fontSize = 13.sp,
                        color = blue,
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        Button(
                            modifier = Modifier
                                .weight(1f)
                                .heightIn(min = 48.dp),
                            shape = RoundedCornerShape(999.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = blue, contentColor = Color.White),
                            onClick = {
                                haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                                service?.approvePendingUsbPairing { ok, msg ->
                                    activity.runOnUiThread {
                                        pairingFeedback = msg
                                        if (ok) pairedMacs = crypto.listPairedMacs()
                                    }
                                }
                            },
                        ) {
                            Text("Approve & Pair", style = MaterialTheme.typography.labelLarge)
                        }
                        OutlinedButton(
                            modifier = Modifier.heightIn(min = 48.dp),
                            shape = RoundedCornerShape(999.dp),
                            onClick = { service?.rejectPendingUsbPairing() },
                        ) {
                            Text("Reject", style = MaterialTheme.typography.labelLarge)
                        }
                    }
                }
            }
        }

        AppleSegmentedControl(
            tabs = listOf("Connect", "Integrations", "Devices"),
            selectedIndex = selectedTab,
            onSelect = { selectedTab = it },
        )

        AnimatedContent(
            targetState = selectedTab,
            transitionSpec = { fadeIn() togetherWith fadeOut() },
            label = "BridgeTabTransition",
        ) { tab ->
            when (tab) {
                0 -> {
                    Column(verticalArrangement = Arrangement.spacedBy(18.dp)) {
                        // Primary Connected Mac Hero Card
                        AppleGroupedCard {
                            Column(
                                modifier = Modifier.padding(18.dp),
                                verticalArrangement = Arrangement.spacedBy(14.dp),
                            ) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(14.dp),
                                ) {
                                    Box(
                                        modifier = Modifier
                                            .size(50.dp)
                                            .clip(RoundedCornerShape(14.dp))
                                            .background(
                                                if (isAuthConnected) green.copy(alpha = 0.16f)
                                                else blue.copy(alpha = 0.14f),
                                            ),
                                        contentAlignment = Alignment.Center,
                                    ) {
                                        Icon(
                                            imageVector = Icons.Rounded.LaptopMac,
                                            contentDescription = null,
                                            tint = if (isAuthConnected) green else blue,
                                            modifier = Modifier.size(26.dp),
                                        )
                                    }
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(
                                            text = runtimeState.connectedMacName ?: "Ready to Connect",
                                            style = MaterialTheme.typography.titleLarge,
                                        )
                                        Text(
                                            text = if (isAuthConnected) {
                                                "Authenticated and syncing securely"
                                            } else {
                                                runtimeState.lastStatusNote
                                            },
                                            style = MaterialTheme.typography.bodyMedium,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                            modifier = Modifier.padding(top = 2.dp),
                                        )
                                    }
                                }

                                if (runtimeState.lastFailureCode != null) {
                                    Box(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .clip(RoundedCornerShape(10.dp))
                                            .background(red.copy(alpha = 0.14f))
                                            .padding(horizontal = 12.dp, vertical = 9.dp),
                                    ) {
                                        Text(
                                            text = "Connection issue: ${runtimeState.lastFailureCode}",
                                            color = red,
                                            style = MaterialTheme.typography.bodyMedium,
                                            fontWeight = FontWeight.Medium,
                                        )
                                    }
                                }

                                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                    Button(
                                        modifier = Modifier
                                            .weight(1f)
                                            .heightIn(min = 48.dp),
                                        shape = RoundedCornerShape(999.dp),
                                        contentPadding = PaddingValues(horizontal = 14.dp, vertical = 12.dp),
                                        colors = ButtonDefaults.buttonColors(containerColor = blue, contentColor = Color.White),
                                        onClick = {
                                            haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                            if (ContextCompat.checkSelfPermission(activity, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                                                launchQrScan()
                                            } else {
                                                cameraPermLauncher.launch(Manifest.permission.CAMERA)
                                            }
                                        },
                                    ) {
                                        Icon(Icons.Rounded.QrCodeScanner, contentDescription = null, modifier = Modifier.size(18.dp))
                                        Spacer(Modifier.width(6.dp))
                                        Text("Scan Mac QR", style = MaterialTheme.typography.labelLarge, maxLines = 1)
                                    }
                                    Button(
                                        modifier = Modifier
                                            .weight(1f)
                                            .heightIn(min = 48.dp),
                                        shape = RoundedCornerShape(999.dp),
                                        contentPadding = PaddingValues(horizontal = 14.dp, vertical = 12.dp),
                                        colors = ButtonDefaults.buttonColors(containerColor = red, contentColor = Color.White),
                                        onClick = {
                                            haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                                            service?.emergencyDisconnect()
                                        },
                                    ) {
                                        Icon(Icons.Rounded.StopCircle, contentDescription = null, modifier = Modifier.size(18.dp))
                                        Spacer(Modifier.width(6.dp))
                                        Text("Disconnect", style = MaterialTheme.typography.labelLarge, maxLines = 1)
                                    }
                                }

                                if (pairingFeedback.isNotEmpty()) {
                                    Text(
                                        text = pairingFeedback,
                                        color = if (pairingFeedback.contains("Paired with")) green else red,
                                        style = MaterialTheme.typography.bodyMedium,
                                        fontWeight = FontWeight.Medium,
                                    )
                                }
                            }
                        }

                        // Remote Connectivity Card
                        Column {
                            AppleSectionTitle(
                                text = "Remote Connectivity",
                                subtitle = "Stay connected when on mobile data or away from home Wi-Fi",
                            )
                            AppleGroupedCard {
                                Column(
                                    modifier = Modifier.padding(18.dp),
                                    verticalArrangement = Arrangement.spacedBy(12.dp),
                                ) {
                                    Text(
                                        text = "Uses Cloudflare Workers for encrypted peer discovery only. Your files, screen, and calls stay direct.",
                                        style = MaterialTheme.typography.bodyMedium,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                    Button(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .heightIn(min = 48.dp),
                                        shape = RoundedCornerShape(999.dp),
                                        colors = ButtonDefaults.buttonColors(containerColor = blue, contentColor = Color.White),
                                        enabled = workerUrlInput.isNotBlank(),
                                        onClick = {
                                            haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                            service?.connectRemoteSignaling(workerUrlInput)
                                        },
                                    ) {
                                        Icon(Icons.Rounded.Cloud, contentDescription = null, modifier = Modifier.size(18.dp))
                                        Spacer(Modifier.width(8.dp))
                                        Text("Connect Remote Signaling", style = MaterialTheme.typography.labelLarge)
                                    }
                                }
                            }
                        }

                        // Technical Details Hidden Cleanly Behind Disclosure
                        AppleDisclosureCard(
                            title = "Manual Setup & Connection Details",
                            subtitle = "LAN IP (${runtimeState.lanIp ?: "Unavailable"}), Signaling URL & JSON pairing",
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Text(
                                    text = "Local Wi-Fi IP: ${runtimeState.lanIp ?: "Unavailable"}",
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                                Text(
                                    text = "Port ${BridgeServerService.WS_PORT}",
                                    fontFamily = FontFamily.Monospace,
                                    fontSize = 14.sp,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }

                            OutlinedTextField(
                                value = workerUrlInput,
                                onValueChange = { workerUrlInput = it },
                                label = { Text("Cloudflare Worker Signaling URL") },
                                modifier = Modifier.fillMaxWidth(),
                                shape = RoundedCornerShape(12.dp),
                                textStyle = MaterialTheme.typography.bodyMedium,
                                colors = OutlinedTextFieldDefaults.colors(
                                    focusedBorderColor = blue,
                                    unfocusedBorderColor = separatorColor,
                                ),
                            )

                            OutlinedTextField(
                                value = manualQrInput,
                                onValueChange = { manualQrInput = it },
                                label = { Text("Paste QR JSON (if camera unavailable)") },
                                modifier = Modifier.fillMaxWidth(),
                                maxLines = 3,
                                shape = RoundedCornerShape(12.dp),
                                textStyle = MaterialTheme.typography.bodyMedium,
                                colors = OutlinedTextFieldDefaults.colors(
                                    focusedBorderColor = blue,
                                    unfocusedBorderColor = separatorColor,
                                ),
                            )

                            OutlinedButton(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = 48.dp),
                                shape = RoundedCornerShape(999.dp),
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
                                Text("Pair with JSON", style = MaterialTheme.typography.labelLarge)
                            }
                        }
                    }
                }

                1 -> {
                    // Integrations Tab with Explicit Required / Optional / Enabled / Restricted Indicators
                    val runtimeGranted = remember(resumeTick) {
                        val baseGranted = listOf(
                            Manifest.permission.CAMERA,
                            Manifest.permission.READ_CONTACTS,
                            Manifest.permission.READ_PHONE_STATE,
                            Manifest.permission.READ_SMS,
                        ).all {
                            ContextCompat.checkSelfPermission(activity, it) == PackageManager.PERMISSION_GRANTED
                        }
                        val mediaGranted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                            ContextCompat.checkSelfPermission(activity, Manifest.permission.READ_MEDIA_IMAGES) == PackageManager.PERMISSION_GRANTED
                        } else {
                            ContextCompat.checkSelfPermission(activity, Manifest.permission.READ_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED
                        }
                        baseGranted && mediaGranted
                    }
                    val accessibilityReady = BridgeAccessibilityService.instance != null
                    val notificationsReady = BridgeNotificationListener.instance != null
                    val batteryIgnored = remember(resumeTick) {
                        val pm = activity.getSystemService(Context.POWER_SERVICE) as PowerManager
                        pm.isIgnoringBatteryOptimizations(activity.packageName)
                    }
                    val dialerHeld = remember(resumeTick) {
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                            val rm = activity.getSystemService(RoleManager::class.java)
                            rm?.isRoleHeld(RoleManager.ROLE_DIALER) == true
                        } else {
                            false
                        }
                    }

                    Column(verticalArrangement = Arrangement.spacedBy(18.dp)) {
                        Column {
                            AppleSectionTitle(
                                text = "Permissions & System Access",
                                subtitle = "Required permissions power file browsing, remote control, and calling",
                            )
                            AppleGroupedCard {
                                AppleIntegrationRow(
                                    icon = Icons.Rounded.Security,
                                    iconBg = blue,
                                    title = "Runtime Permissions",
                                    subtitle = "Camera, files, photos, contacts, SMS & phone state",
                                    statusLabel = if (runtimeGranted) "Enabled" else "Required",
                                    statusTone = if (runtimeGranted) StatusTone.POSITIVE else StatusTone.WARNING,
                                    actionLabel = if (runtimeGranted) "Review" else "Grant",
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
                                )
                                AppleDivider()
                                AppleIntegrationRow(
                                    icon = Icons.Rounded.AccessibilityNew,
                                    iconBg = BridgeColors.Indigo,
                                    title = "Remote Touch Control",
                                    subtitle = "Accessibility service lets Mac clicks control the phone",
                                    statusLabel = if (accessibilityReady) "Enabled" else "Required",
                                    statusTone = if (accessibilityReady) StatusTone.POSITIVE else StatusTone.WARNING,
                                    actionLabel = if (accessibilityReady) "Settings" else "Enable",
                                    onClick = {
                                        activity.startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
                                    },
                                )
                                if (!accessibilityReady) {
                                    AppleDivider()
                                    AppleIntegrationRow(
                                        icon = Icons.Rounded.Settings,
                                        iconBg = BridgeColors.OrangeLight,
                                        title = "Allow Restricted Settings",
                                        subtitle = "Required on Xiaomi MIUI before enabling Accessibility",
                                        statusLabel = "MIUI Restricted",
                                        statusTone = StatusTone.WARNING,
                                        actionLabel = "App Info",
                                        onClick = {
                                            val appInfoIntent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                                                data = Uri.parse("package:${activity.packageName}")
                                            }
                                            activity.startActivity(appInfoIntent)
                                        },
                                    )
                                }
                                AppleDivider()
                                AppleIntegrationRow(
                                    icon = Icons.Rounded.Notifications,
                                    iconBg = BridgeColors.RedLight,
                                    title = "Notification Sync",
                                    subtitle = "Mirror Android notifications to macOS Notification Center",
                                    statusLabel = if (notificationsReady) "Enabled" else "Optional",
                                    statusTone = if (notificationsReady) StatusTone.POSITIVE else StatusTone.NEUTRAL,
                                    actionLabel = if (notificationsReady) "Manage" else "Enable",
                                    onClick = {
                                        activity.startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
                                    },
                                )
                                AppleDivider()
                                AppleIntegrationRow(
                                    icon = Icons.Rounded.CastConnected,
                                    iconBg = BridgeColors.Purple,
                                    title = "Remote Screen Capture",
                                    subtitle = "Approve MediaProjection for off-network screen mirroring",
                                    statusLabel = "Optional",
                                    statusTone = StatusTone.NEUTRAL,
                                    actionLabel = "Approve",
                                    onClick = onRequestMediaProjection,
                                )
                                AppleDivider()
                                AppleIntegrationRow(
                                    icon = Icons.Rounded.Call,
                                    iconBg = BridgeColors.GreenFillLight,
                                    title = "Default Dialer Role",
                                    subtitle = "Full InCallService support (Companion fallback active otherwise)",
                                    statusLabel = if (dialerHeld) "Enabled" else "Optional",
                                    statusTone = if (dialerHeld) StatusTone.POSITIVE else StatusTone.NEUTRAL,
                                    actionLabel = "Configure",
                                    onClick = {
                                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                                            val rm = activity.getSystemService(RoleManager::class.java)
                                            if (rm != null && rm.isRoleAvailable(RoleManager.ROLE_DIALER)) {
                                                dialerRoleLauncher.launch(rm.createRequestRoleIntent(RoleManager.ROLE_DIALER))
                                            }
                                        }
                                    },
                                )
                                AppleDivider()
                                AppleIntegrationRow(
                                    icon = Icons.Rounded.BatteryChargingFull,
                                    iconBg = BridgeColors.Teal,
                                    title = "Unrestricted Background",
                                    subtitle = "Prevents MIUI from sleeping BridgeOS during transfers or calls",
                                    statusLabel = if (batteryIgnored) "Enabled" else "Recommended",
                                    statusTone = if (batteryIgnored) StatusTone.POSITIVE else StatusTone.WARNING,
                                    actionLabel = if (batteryIgnored) "Enabled" else "Allow",
                                    onClick = {
                                        val pm = activity.getSystemService(Context.POWER_SERVICE) as PowerManager
                                        if (!pm.isIgnoringBatteryOptimizations(activity.packageName)) {
                                            val i = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                                                data = Uri.parse("package:${activity.packageName}")
                                            }
                                            activity.startActivity(i)
                                        }
                                    },
                                )
                            }
                        }

                        AppleDisclosureCard(
                            title = "Cellular Call Audio Information",
                            subtitle = "Why carrier SIM audio stays on phone speaker or Bluetooth",
                        ) {
                            Text(
                                text = runtimeState.cellularAudioNote,
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                }

                else -> {
                    // Devices Tab
                    Column(verticalArrangement = Arrangement.spacedBy(18.dp)) {
                        Column {
                            AppleSectionTitle(
                                text = "This Device Identity",
                                subtitle = "Hardware-backed Android Keystore ECDSA key",
                            )
                            AppleGroupedCard {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(16.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(14.dp),
                                ) {
                                    Box(
                                        modifier = Modifier
                                            .size(38.dp)
                                            .clip(RoundedCornerShape(10.dp))
                                            .background(blue),
                                        contentAlignment = Alignment.Center,
                                    ) {
                                        Icon(
                                            imageVector = Icons.Rounded.Key,
                                            contentDescription = null,
                                            tint = Color.White,
                                            modifier = Modifier.size(20.dp),
                                        )
                                    }
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(
                                            text = "ECDSA P-256 Fingerprint",
                                            style = MaterialTheme.typography.titleMedium,
                                        )
                                        Text(
                                            text = identity?.fingerprint ?: "Loading…",
                                            fontFamily = FontFamily.Monospace,
                                            fontSize = 13.5.sp,
                                            lineHeight = 19.sp,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                            modifier = Modifier.padding(top = 4.dp),
                                        )
                                    }
                                }
                            }
                        }

                        Column {
                            AppleSectionTitle(
                                text = "Trusted Macs (${pairedMacs.size})",
                                subtitle = "Authorized desktop computers allowed to connect",
                            )
                            AppleGroupedCard {
                                if (pairedMacs.isEmpty()) {
                                    Text(
                                        text = "No paired Macs yet. Use Scan Mac QR on Connect to trust your Mac.",
                                        style = MaterialTheme.typography.bodyLarge,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        modifier = Modifier.padding(18.dp),
                                    )
                                } else {
                                    pairedMacs.forEachIndexed { idx, mac ->
                                        if (idx > 0) AppleDivider()
                                        Row(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .heightIn(min = 68.dp)
                                                .padding(horizontal = 16.dp, vertical = 14.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                        ) {
                                            Box(
                                                modifier = Modifier
                                                    .size(36.dp)
                                                    .clip(RoundedCornerShape(9.dp))
                                                    .background(if (mac.revoked) red else green),
                                                contentAlignment = Alignment.Center,
                                            ) {
                                                Icon(
                                                    imageVector = if (mac.revoked) Icons.Rounded.Computer else Icons.Rounded.CheckCircle,
                                                    contentDescription = null,
                                                    tint = Color.White,
                                                    modifier = Modifier.size(19.dp),
                                                )
                                            }
                                            Spacer(modifier = Modifier.width(14.dp))
                                            Column(modifier = Modifier.weight(1f)) {
                                                Text(
                                                    text = mac.deviceName,
                                                    style = MaterialTheme.typography.titleMedium,
                                                )
                                                Text(
                                                    text = mac.fingerprint,
                                                    fontFamily = FontFamily.Monospace,
                                                    fontSize = 13.sp,
                                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis,
                                                    modifier = Modifier.padding(top = 2.dp),
                                                )
                                            }
                                            Spacer(modifier = Modifier.width(10.dp))
                                            if (mac.revoked) {
                                                AppleStatusPill(label = "Revoked", tone = StatusTone.ERROR)
                                            } else {
                                                OutlinedButton(
                                                    modifier = Modifier.heightIn(min = 42.dp),
                                                    shape = RoundedCornerShape(999.dp),
                                                    onClick = {
                                                        haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                                                        crypto.revokeMac(mac.deviceId)
                                                        pairedMacs = crypto.listPairedMacs()
                                                    },
                                                ) {
                                                    Text("Revoke", color = red, style = MaterialTheme.typography.labelLarge)
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        Spacer(modifier = Modifier.height(16.dp))
    }
}
