package dev.bridgeos.app.comms

import android.os.Build
import android.telecom.Call
import android.telecom.CallAudioState
import android.telecom.InCallService
import android.telecom.VideoProfile
import org.json.JSONObject

class BridgeInCallService : InCallService() {

    companion object {
        @Volatile
        var instance: BridgeInCallService? = null
            private set

        @Volatile
        var onCallStatusChanged: ((JSONObject) -> Unit)? = null
    }

    private var activeCall: Call? = null
    private var isMuted: Boolean = false
    private var currentRoute: String = "earpiece"
    private var cellularNote: String = "Unverified"
    private var connectedAtMs: Long? = null

    private val callback = object : Call.Callback() {
        override fun onStateChanged(call: Call, state: Int) {
            if (state == Call.STATE_ACTIVE && connectedAtMs == null) {
                connectedAtMs = System.currentTimeMillis()
            }
            emitStatus(call)
        }
    }

    override fun onCreate() {
        super.onCreate()
        instance = this
        val probe = ContactsSmsProvider(this).probeCellularCallAudioSupport()
        cellularNote = probe.note
    }

    override fun onDestroy() {
        super.onDestroy()
        instance = null
    }

    override fun onCallAdded(call: Call) {
        super.onCallAdded(call)
        activeCall?.unregisterCallback(callback)
        activeCall = call
        connectedAtMs = null
        call.registerCallback(callback)
        emitStatus(call)
    }

    override fun onCallRemoved(call: Call) {
        super.onCallRemoved(call)
        call.unregisterCallback(callback)
        if (activeCall == call) {
            activeCall = null
            connectedAtMs = null
        }
        emitIdleStatus(call)
    }

    override fun onCallAudioStateChanged(audioState: CallAudioState?) {
        super.onCallAudioStateChanged(audioState)
        audioState ?: return
        isMuted = audioState.isMuted
        currentRoute = when (audioState.route) {
            CallAudioState.ROUTE_SPEAKER -> "speaker"
            CallAudioState.ROUTE_BLUETOOTH -> "bluetooth"
            CallAudioState.ROUTE_WIRED_HEADSET -> "wired_headset"
            else -> "earpiece"
        }
        activeCall?.let { emitStatus(it) }
    }

    fun answer() {
        activeCall?.answer(VideoProfile.STATE_AUDIO_ONLY)
    }

    fun reject() {
        activeCall?.let { call ->
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                call.reject(Call.REJECT_REASON_DECLINED)
            } else {
                @Suppress("DEPRECATION")
                call.reject(false, null)
            }
        }
    }

    fun end() {
        activeCall?.disconnect()
    }

    fun setMuteState(mute: Boolean) {
        isMuted = mute
        setMuted(mute)
        activeCall?.let { emitStatus(it) }
    }

    fun selectRoute(route: String) {
        val code = when (route) {
            "speaker" -> CallAudioState.ROUTE_SPEAKER
            "bluetooth" -> CallAudioState.ROUTE_BLUETOOTH
            "wired_headset" -> CallAudioState.ROUTE_WIRED_HEADSET
            else -> CallAudioState.ROUTE_EARPIECE
        }
        setAudioRoute(code)
    }

    private fun emitStatus(call: Call) {
        val rawState = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            call.details?.state ?: Call.STATE_NEW
        } else {
            @Suppress("DEPRECATION")
            call.state
        }
        val stateName = when (rawState) {
            Call.STATE_RINGING -> "ringing_incoming"
            Call.STATE_DIALING, Call.STATE_CONNECTING -> "dialing"
            Call.STATE_ACTIVE -> "active"
            Call.STATE_HOLDING -> "holding"
            Call.STATE_DISCONNECTED, Call.STATE_DISCONNECTING -> "disconnected"
            else -> "idle"
        }
        val num = call.details?.handle?.schemeSpecificPart ?: "Unknown"
        val resolvedName = call.details?.callerDisplayName?.takeIf { it.isNotEmpty() }
            ?: ContactsSmsProvider(this).lookupContactName(num)
        val json = JSONObject().apply {
            put("callId", "${call.hashCode()}-$num")
            put("number", num)
            resolvedName?.let { put("contactName", it) }
            put("state", stateName)
            put("isMuted", isMuted)
            put("audioRoute", currentRoute)
            put("startedAt", call.details?.creationTimeMillis ?: System.currentTimeMillis())
            connectedAtMs?.let { put("connectedAt", it) }
            put("dialerRoleHeld", true)
            put("capabilitySource", "incall_service")
            put("cellularAudioSupportedOnMac", false)
            put("cellularAudioNote", cellularNote)
        }
        onCallStatusChanged?.invoke(json)
    }

    fun currentStatusSnapshot(): JSONObject? = activeCall?.let { buildStatusJson(it) }

    private fun buildStatusJson(call: Call): JSONObject {
        val rawState = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            call.details?.state ?: Call.STATE_NEW
        } else {
            @Suppress("DEPRECATION")
            call.state
        }
        val stateName = when (rawState) {
            Call.STATE_RINGING -> "ringing_incoming"
            Call.STATE_DIALING, Call.STATE_CONNECTING -> "dialing"
            Call.STATE_ACTIVE -> "active"
            Call.STATE_HOLDING -> "holding"
            Call.STATE_DISCONNECTED, Call.STATE_DISCONNECTING -> "disconnected"
            else -> "idle"
        }
        val num = call.details?.handle?.schemeSpecificPart ?: "Unknown"
        val resolvedName = call.details?.callerDisplayName?.takeIf { it.isNotEmpty() }
            ?: ContactsSmsProvider(this).lookupContactName(num)
        return JSONObject().apply {
            put("callId", "${call.hashCode()}-$num")
            put("number", num)
            resolvedName?.let { put("contactName", it) }
            put("state", stateName)
            put("isMuted", isMuted)
            put("audioRoute", currentRoute)
            put("startedAt", call.details?.creationTimeMillis ?: System.currentTimeMillis())
            connectedAtMs?.let { put("connectedAt", it) }
            put("dialerRoleHeld", true)
            put("capabilitySource", "incall_service")
            put("cellularAudioSupportedOnMac", false)
            put("cellularAudioNote", cellularNote)
        }
    }

    private fun emitIdleStatus(call: Call) {
        val num = call.details?.handle?.schemeSpecificPart ?: ""
        val json = JSONObject().apply {
            put("callId", "${call.hashCode()}-$num")
            put("number", num)
            put("state", "disconnected")
            put("isMuted", false)
            put("audioRoute", currentRoute)
            put("startedAt", System.currentTimeMillis())
            put("dialerRoleHeld", true)
            put("capabilitySource", "incall_service")
            put("cellularAudioSupportedOnMac", false)
            put("cellularAudioNote", cellularNote)
        }
        onCallStatusChanged?.invoke(json)
    }
}
