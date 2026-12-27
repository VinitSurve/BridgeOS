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
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.KeyboardArrowRight
import androidx.compose.material.icons.rounded.AccessibilityNew
import androidx.compose.material.icons.rounded.BatteryChargingFull
import androidx.compose.material.icons.rounded.Call
import androidx.compose.material.icons.rounded.CastConnected
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.Cloud
import androidx.compose.material.icons.rounded.Computer
import androidx.compose.material.icons.rounded.Key
import androidx.compose.material.icons.rounded.Notifications
import androidx.compose.material.icons.rounded.QrCodeScanner
import androidx.compose.material.icons.rounded.Security
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material.icons.rounded.Smartphone
import androidx.compose.material.icons.rounded.StopCircle
import androidx.compose.material.icons.rounded.VerifiedUser
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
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
import androidx.compose.ui.graphics.vector.ImageVector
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
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private object ApplePalette {
    val Blue = Color(0xFF007AFF)
    val BlueDark = Color(0xFF0A84FF)
    val Green = Color(0xFF34C759)
    val GreenDark = Color(0xFF30D158)
    val Orange = Color(0xFFFF9500)
    val Red = Color(0xFFFF3B30)
    val RedDark = Color(0xFFFF453A)
    val Indigo = Color(0xFF5856D6)
    val Purple = Color(0xFFAF52DE)
    val Teal = Color(0xFF32ADE6)

    val LightBg = Color(0xFFF2F2F7)
    val LightCard = Color(0xFFFFFFFF)
    val LightFill = Color(0x14767680)
    val LightSeparator = Color(0xFFE5E5EA)
    val LightSecondaryText = Color(0xFF6C6C70)

    val DarkBg = Color(0xFF000000)
    val DarkCard = Color(0xFF1C1C1E)
    val DarkFill = Color(0x3D767680)
    val DarkSeparator = Color(0xFF38383A)
    val DarkSecondaryText = Color(0xFF8E8E93)
}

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
            val isDark = isSystemInDarkTheme()
            val colorScheme = if (isDark) {
                darkColorScheme(
                    primary = ApplePalette.BlueDark,
                    background = ApplePalette.DarkBg,
                    surface = ApplePalette.DarkCard,
                    onBackground = Color.White,
                    onSurface = Color.White,
                    onSurfaceVariant = ApplePalette.DarkSecondaryText,
                    error = ApplePalette.RedDark,
                )
            } else {
                lightColorScheme(
                    primary = ApplePalette.Blue,
                    background = ApplePalette.LightBg,
                    surface = ApplePalette.LightCard,
                    onBackground = Color.Black,
                    onSurface = Color.Black,
                    onSurfaceVariant = ApplePalette.LightSecondaryText,
                    error = ApplePalette.Red,
                )
            }
            MaterialTheme(colorScheme = colorScheme) {
                Surface(
                    modifier = Modifier.fillMaxSize(),
                    color = if (isDark) ApplePalette.DarkBg else ApplePalette.LightBg,
                ) {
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
private fun AppleSectionLabel(text: String) {
    Text(
        text = text.uppercase(),
        fontSize = 12.sp,
        fontWeight = FontWeight.Medium,
        letterSpacing = 0.5.sp,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.padding(start = 14.dp, bottom = 6.dp),
    )
}

@Composable
private fun AppleGroupedCard(
    content: @Composable ColumnScope.() -> Unit,
) {
    val isDark = isSystemInDarkTheme()
    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(14.dp),
        color = if (isDark) ApplePalette.DarkCard else ApplePalette.LightCard,
        tonalElevation = 0.dp,
        shadowElevation = 0.dp,
    ) {
        Column(modifier = Modifier.fillMaxWidth(), content = content)
    }
}

@Composable
private fun AppleHairlineDivider() {
    val isDark = isSystemInDarkTheme()
    HorizontalDivider(
        modifier = Modifier.padding(start = 52.dp),
        thickness = 0.5.dp,
        color = if (isDark) ApplePalette.DarkSeparator else ApplePalette.LightSeparator,
    )
}

@Composable
private fun AppleIconRow(
    icon: ImageVector,
    iconBg: Color,
    title: String,
    subtitle: String? = null,
    trailingText: String? = null,
    trailingPositive: Boolean = false,
    showChevron: Boolean = true,
    onClick: (() -> Unit)? = null,
) {
    val isDark = isSystemInDarkTheme()
    val green = if (isDark) ApplePalette.GreenDark else ApplePalette.Green
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier)
            .padding(horizontal = 14.dp, vertical = 11.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            modifier = Modifier
                .size(28.dp)
                .clip(RoundedCornerShape(7.dp))
                .background(iconBg),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                imageVector = icon,
                contentDescription = null,
                tint = Color.White,
                modifier = Modifier.size(16.dp),
            )
        }
        Spacer(modifier = Modifier.width(12.dp))
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = title,
                fontSize = 15.sp,
                fontWeight = FontWeight.Medium,
                color = MaterialTheme.colorScheme.onSurface,
            )
            if (!subtitle.isNullOrBlank()) {
                Text(
                    text = subtitle,
                    fontSize = 12.sp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        if (trailingText != null) {
            Spacer(modifier = Modifier.width(8.dp))
            Text(
                text = trailingText,
                fontSize = 13.sp,
                fontWeight = if (trailingPositive) FontWeight.SemiBold else FontWeight.Normal,
                color = if (trailingPositive) green else MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        if (showChevron && onClick != null) {
            Spacer(modifier = Modifier.width(4.dp))
            Icon(
                imageVector = Icons.AutoMirrored.Rounded.KeyboardArrowRight,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.6f),
                modifier = Modifier.size(18.dp),
            )
        }
    }
}

@Composable
private fun AppleSegmentedTabs(
    tabs: List<String>,
    selectedIndex: Int,
    onSelect: (Int) -> Unit,
) {
    val isDark = isSystemInDarkTheme()
    val containerColor = if (isDark) ApplePalette.DarkFill else ApplePalette.LightFill
    val thumbColor = if (isDark) Color(0xFF3A3A3C) else Color.White
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .background(containerColor)
            .padding(3.dp),
        horizontalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        tabs.forEachIndexed { idx, label ->
            val selected = idx == selectedIndex
            Box(
                modifier = Modifier
                    .weight(1f)
                    .clip(RoundedCornerShape(8.dp))
                    .background(if (selected) thumbColor else Color.Transparent)
                    .clickable { onSelect(idx) }
                    .padding(vertical = 7.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = label,
                    fontSize = 13.sp,
                    fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
                    color = if (selected) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

@Composable
fun BridgeAndroidApp(
    activity: Activity,
    service: BridgeServerService?,
    onRequestMediaProjection: () -> Unit,
) {
    val isDark = isSystemInDarkTheme()
    val blue = if (isDark) ApplePalette.BlueDark else ApplePalette.Blue
    val green = if (isDark) ApplePalette.GreenDark else ApplePalette.Green
    val red = if (isDark) ApplePalette.RedDark else ApplePalette.Red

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
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 14.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        // iOS Large Title Navigation Header
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column {
                Text(
                    text = "BridgeOS",
                    fontSize = 30.sp,
                    fontWeight = FontWeight.Bold,
                    letterSpacing = (-0.6).sp,
                )
                Text(
                    text = "Continuity companion for Mac",
                    fontSize = 13.sp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            Row(
                modifier = Modifier
                    .clip(RoundedCornerShape(999.dp))
                    .background(
                        if (isAuthConnected) green.copy(alpha = 0.16f)
                        else MaterialTheme.colorScheme.surface,
                    )
                    .padding(horizontal = 10.dp, vertical = 5.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Box(
                    modifier = Modifier
                        .size(8.dp)
                        .clip(CircleShape)
                        .background(if (isAuthConnected) green else ApplePalette.Orange),
                )
                Text(
                    text = if (isAuthConnected) runtimeState.activeTransport.uppercase() else "Standby",
                    fontSize = 12.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = if (isAuthConnected) green else MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }

        // Pending USB/LAN Pairing Request Sheet Banner (Visible on all tabs)
        pendingUsbOffer?.let { offer ->
            AppleGroupedCard {
                Column(
                    modifier = Modifier.padding(14.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Icon(Icons.Rounded.VerifiedUser, contentDescription = null, tint = blue)
                        Text(
                            "Pairing Request · ${offer.macName}",
                            fontWeight = FontWeight.SemiBold,
                            fontSize = 15.sp,
                        )
                    }
                    Text(
                        "${offer.model} · ID ${offer.correlationId}",
                        fontSize = 12.sp,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Text(
                        offer.fingerprint,
                        fontFamily = FontFamily.Monospace,
                        fontSize = 11.sp,
                        color = blue,
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(
                            modifier = Modifier.weight(1f),
                            shape = RoundedCornerShape(999.dp),
                            colors = ButtonDefaults.buttonColors(
                                containerColor = blue,
                                contentColor = Color.White,
                            ),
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
                        OutlinedButton(
                            shape = RoundedCornerShape(999.dp),
                            onClick = { service?.rejectPendingUsbPairing() },
                        ) {
                            Text("Reject")
                        }
                    }
                }
            }
        }

        AppleSegmentedTabs(
            tabs = listOf("Connect", "Integrations", "Devices"),
            selectedIndex = selectedTab,
            onSelect = { selectedTab = it },
        )

        if (selectedTab == 0) {
            // Connect Tab
            AppleGroupedCard {
                Column(
                    modifier = Modifier.padding(14.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Box(
                            modifier = Modifier
                                .size(38.dp)
                                .clip(RoundedCornerShape(10.dp))
                                .background(blue.copy(alpha = 0.14f)),
                            contentAlignment = Alignment.Center,
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.Smartphone,
                                contentDescription = null,
                                tint = blue,
                                modifier = Modifier.size(21.dp),
                            )
                        }
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = runtimeState.connectedMacName ?: "Ready for Mac Connection",
                                fontSize = 15.sp,
                                fontWeight = FontWeight.SemiBold,
                            )
                            Text(
                                text = "${runtimeState.activeTransport.uppercase()} · ${runtimeState.authState.uppercase()}",
                                fontSize = 12.sp,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }

                    Text(
                        text = runtimeState.lastStatusNote,
                        fontSize = 12.sp,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )

                    if (runtimeState.lastFailureCode != null) {
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(8.dp))
                                .background(red.copy(alpha = 0.12f))
                                .padding(horizontal = 10.dp, vertical = 6.dp),
                        ) {
                            Text(
                                text = "Error Code: ${runtimeState.lastFailureCode}",
                                color = red,
                                fontWeight = FontWeight.Medium,
                                fontSize = 12.sp,
                            )
                        }
                    }

                    HorizontalDivider(
                        thickness = 0.5.dp,
                        color = if (isDark) ApplePalette.DarkSeparator else ApplePalette.LightSeparator,
                    )

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text(
                            "LAN ${runtimeState.lanIp ?: "Unavailable"}",
                            fontSize = 12.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        Text(
                            "Port ${BridgeServerService.WS_PORT}",
                            fontFamily = FontFamily.Monospace,
                            fontSize = 12.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }

                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(
                            modifier = Modifier.weight(1f),
                            shape = RoundedCornerShape(999.dp),
                            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 10.dp),
                            colors = ButtonDefaults.buttonColors(
                                containerColor = blue,
                                contentColor = Color.White,
                            ),
                            onClick = {
                                if (ContextCompat.checkSelfPermission(activity, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                                    launchQrScan()
                                } else {
                                    cameraPermLauncher.launch(Manifest.permission.CAMERA)
                                }
                            },
                        ) {
                            Icon(Icons.Rounded.QrCodeScanner, contentDescription = null, modifier = Modifier.size(15.dp))
                            Spacer(Modifier.width(5.dp))
                            Text("Scan Mac QR", fontSize = 13.sp, maxLines = 1)
                        }
                        Button(
                            modifier = Modifier.weight(1f),
                            shape = RoundedCornerShape(999.dp),
                            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 10.dp),
                            colors = ButtonDefaults.buttonColors(
                                containerColor = red,
                                contentColor = Color.White,
                            ),
                            onClick = { service?.emergencyDisconnect() },
                        ) {
                            Icon(Icons.Rounded.StopCircle, contentDescription = null, modifier = Modifier.size(15.dp))
                            Spacer(Modifier.width(5.dp))
                            Text("Emergency Stop", fontSize = 13.sp, maxLines = 1)
                        }
                    }

                    if (pairingFeedback.isNotEmpty()) {
                        Text(
                            text = pairingFeedback,
                            color = if (pairingFeedback.contains("Paired with")) green else red,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium,
                        )
                    }
                }
            }

            Column {
                AppleSectionLabel("Remote Cloudflare & Manual Pairing")
                AppleGroupedCard {
                    Column(
                        modifier = Modifier.padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        OutlinedTextField(
                            value = workerUrlInput,
                            onValueChange = { workerUrlInput = it },
                            label = { Text("Cloudflare Worker Signaling URL") },
                            placeholder = { Text("https://bridgeos-signaling.yourname.workers.dev") },
                            modifier = Modifier.fillMaxWidth(),
                            shape = RoundedCornerShape(10.dp),
                            colors = OutlinedTextFieldDefaults.colors(
                                focusedBorderColor = blue,
                                unfocusedBorderColor = if (isDark) ApplePalette.DarkSeparator else ApplePalette.LightSeparator,
                            ),
                        )
                        Button(
                            modifier = Modifier.fillMaxWidth(),
                            shape = RoundedCornerShape(999.dp),
                            colors = ButtonDefaults.buttonColors(
                                containerColor = blue,
                                contentColor = Color.White,
                            ),
                            enabled = workerUrlInput.isNotBlank(),
                            onClick = { service?.connectRemoteSignaling(workerUrlInput) },
                        ) {
                            Icon(Icons.Rounded.Cloud, contentDescription = null, modifier = Modifier.size(16.dp))
                            Spacer(Modifier.width(6.dp))
                            Text("Connect Remote Signaling")
                        }

                        HorizontalDivider(
                            thickness = 0.5.dp,
                            color = if (isDark) ApplePalette.DarkSeparator else ApplePalette.LightSeparator,
                        )

                        OutlinedTextField(
                            value = manualQrInput,
                            onValueChange = { manualQrInput = it },
                            label = { Text("Paste QR JSON (if camera unavailable)") },
                            modifier = Modifier.fillMaxWidth(),
                            maxLines = 3,
                            shape = RoundedCornerShape(10.dp),
                            colors = OutlinedTextFieldDefaults.colors(
                                focusedBorderColor = blue,
                                unfocusedBorderColor = if (isDark) ApplePalette.DarkSeparator else ApplePalette.LightSeparator,
                            ),
                        )
                        OutlinedButton(
                            modifier = Modifier.fillMaxWidth(),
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
                            Text("Pair with JSON")
                        }
                    }
                }
            }
        } else if (selectedTab == 1) {
            // Integrations Tab (iOS Settings grouped rows)
            val accessibilityReady = BridgeAccessibilityService.instance != null
            val notificationsReady = BridgeNotificationListener.instance != null

            Column {
                AppleSectionLabel("Permissions & System Access")
                AppleGroupedCard {
                    AppleIconRow(
                        icon = Icons.Rounded.Security,
                        iconBg = blue,
                        title = "Runtime Permissions",
                        subtitle = "Media, Contacts, SMS & Call state",
                        trailingText = "Grant",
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
                    AppleHairlineDivider()
                    AppleIconRow(
                        icon = Icons.Rounded.AccessibilityNew,
                        iconBg = ApplePalette.Indigo,
                        title = "Remote Control (Accessibility)",
                        subtitle = if (accessibilityReady) "Touch & gesture injection enabled" else "Tap to allow Mac trackpad input",
                        trailingText = if (accessibilityReady) "Active" else "Enable",
                        trailingPositive = accessibilityReady,
                        onClick = {
                            activity.startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
                        },
                    )
                    if (!accessibilityReady) {
                        AppleHairlineDivider()
                        AppleIconRow(
                            icon = Icons.Rounded.Settings,
                            iconBg = ApplePalette.Orange,
                            title = "App Info (MIUI Restricted Settings)",
                            subtitle = "Enable restricted permissions on Xiaomi MIUI",
                            onClick = {
                                val appInfoIntent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                                    data = Uri.parse("package:${activity.packageName}")
                                }
                                activity.startActivity(appInfoIntent)
                            },
                        )
                    }
                    AppleHairlineDivider()
                    AppleIconRow(
                        icon = Icons.Rounded.Notifications,
                        iconBg = red,
                        title = "Notification Sync",
                        subtitle = "Mirror Android notifications to macOS",
                        trailingText = if (notificationsReady) "Active" else "Enable",
                        trailingPositive = notificationsReady,
                        onClick = {
                            activity.startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
                        },
                    )
                    AppleHairlineDivider()
                    AppleIconRow(
                        icon = Icons.Rounded.CastConnected,
                        iconBg = ApplePalette.Purple,
                        title = "Approve Screen Capture",
                        subtitle = "Required for remote WebRTC screen streaming",
                        onClick = onRequestMediaProjection,
                    )
                    AppleHairlineDivider()
                    AppleIconRow(
                        icon = Icons.Rounded.Call,
                        iconBg = green,
                        title = "Default Dialer Role",
                        subtitle = "Full InCallService signaling when set",
                        onClick = {
                            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                                val rm = activity.getSystemService(RoleManager::class.java)
                                if (rm != null && rm.isRoleAvailable(RoleManager.ROLE_DIALER)) {
                                    dialerRoleLauncher.launch(rm.createRequestRoleIntent(RoleManager.ROLE_DIALER))
                                }
                            }
                        },
                    )
                    AppleHairlineDivider()
                    AppleIconRow(
                        icon = Icons.Rounded.BatteryChargingFull,
                        iconBg = ApplePalette.Teal,
                        title = "Background Battery Access",
                        subtitle = "Disable MIUI/Android background throttling",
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

            Column {
                AppleSectionLabel("Cellular Call Audio Boundary")
                AppleGroupedCard {
                    Text(
                        text = runtimeState.cellularAudioNote,
                        fontSize = 12.sp,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(14.dp),
                    )
                }
            }
        } else {
            // Devices & Identity Tab
            Column {
                AppleSectionLabel("Android Keystore Identity")
                AppleGroupedCard {
                    AppleIconRow(
                        icon = Icons.Rounded.Key,
                        iconBg = blue,
                        title = "ECDSA P-256 Fingerprint",
                        subtitle = identity?.fingerprint ?: "Loading...",
                        showChevron = false,
                    )
                }
            }

            Column {
                AppleSectionLabel("Paired Macs (${pairedMacs.size})")
                AppleGroupedCard {
                    if (pairedMacs.isEmpty()) {
                        Text(
                            text = "No paired Mac devices yet. Use Scan Mac QR on Connect.",
                            fontSize = 13.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(14.dp),
                        )
                    } else {
                        pairedMacs.forEachIndexed { idx, mac ->
                            if (idx > 0) AppleHairlineDivider()
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 14.dp, vertical = 11.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Box(
                                    modifier = Modifier
                                        .size(30.dp)
                                        .clip(RoundedCornerShape(7.dp))
                                        .background(if (mac.revoked) red else green),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Icon(
                                        imageVector = if (mac.revoked) Icons.Rounded.Computer else Icons.Rounded.CheckCircle,
                                        contentDescription = null,
                                        tint = Color.White,
                                        modifier = Modifier.size(16.dp),
                                    )
                                }
                                Spacer(modifier = Modifier.width(12.dp))
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = mac.deviceName + if (mac.revoked) " (REVOKED)" else "",
                                        fontWeight = FontWeight.Medium,
                                        fontSize = 14.sp,
                                    )
                                    Text(
                                        text = mac.fingerprint,
                                        fontFamily = FontFamily.Monospace,
                                        fontSize = 11.sp,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                                if (!mac.revoked) {
                                    Spacer(modifier = Modifier.width(8.dp))
                                    OutlinedButton(
                                        shape = RoundedCornerShape(999.dp),
                                        onClick = {
                                            crypto.revokeMac(mac.deviceId)
                                            pairedMacs = crypto.listPairedMacs()
                                        },
                                    ) {
                                        Text("Revoke", color = red, fontSize = 12.sp)
                                    }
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
