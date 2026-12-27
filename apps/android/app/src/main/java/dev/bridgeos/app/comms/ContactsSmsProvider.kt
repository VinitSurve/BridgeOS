package dev.bridgeos.app.comms

import android.Manifest
import android.annotation.SuppressLint
import android.app.role.RoleManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioDeviceInfo
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.MediaRecorder
import android.net.Uri
import android.os.Build
import android.provider.CallLog
import android.provider.ContactsContract
import android.provider.Telephony
import android.telecom.TelecomManager
import android.telephony.SmsManager
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject

data class CellularAudioProbeResult(
    val supported: Boolean,
    val note: String,
)

class ContactsSmsProvider(private val context: Context) {

    fun hasPermission(perm: String): Boolean =
        ContextCompat.checkSelfPermission(context, perm) == PackageManager.PERMISSION_GRANTED

    /**
     * Empirically tests whether unrooted Android allows VOICE_CALL audio capture on this device.
     * On standard Android 10+ devices without privileged CAPTURE_AUDIO_OUTPUT, initialization fails cleanly.
     */
    fun probeCellularCallAudioSupport(): CellularAudioProbeResult {
        if (!hasPermission(Manifest.permission.RECORD_AUDIO)) {
            return CellularAudioProbeResult(
                supported = false,
                note = "RECORD_AUDIO permission not granted; cellular VOICE_CALL audio capture also requires privileged CAPTURE_AUDIO_OUTPUT on Android 10+.",
            )
        }
        val minBuf = AudioRecord.getMinBufferSize(
            16000,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
        )
        return try {
            val rec = AudioRecord(
                MediaRecorder.AudioSource.VOICE_CALL,
                16000,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                maxOf(minBuf, 4096),
            )
            val initialized = rec.state == AudioRecord.STATE_INITIALIZED
            rec.release()
            if (initialized) {
                CellularAudioProbeResult(
                    supported = true,
                    note = "AudioSource.VOICE_CALL initialized on this device.",
                )
            } else {
                CellularAudioProbeResult(
                    supported = false,
                    note = "Android rejected AudioSource.VOICE_CALL (STATE_UNINITIALIZED; third-party apps lack CAPTURE_AUDIO_OUTPUT).",
                )
            }
        } catch (se: SecurityException) {
            CellularAudioProbeResult(
                supported = false,
                note = "Blocked by Android OS (SecurityException: ${se.message ?: "EX_SECURITY"}).",
            )
        } catch (t: Throwable) {
            CellularAudioProbeResult(
                supported = false,
                note = "Cellular call audio capture unavailable (${t.javaClass.simpleName}: ${t.message}).",
            )
        }
    }

    fun queryContacts(limit: Int = 250): JSONArray {
        val arr = JSONArray()
        if (!hasPermission(Manifest.permission.READ_CONTACTS)) return arr
        val map = LinkedHashMap<String, JSONObject>()

        context.contentResolver.query(
            ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
            arrayOf(
                ContactsContract.CommonDataKinds.Phone.CONTACT_ID,
                ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME,
                ContactsContract.CommonDataKinds.Phone.NUMBER,
                ContactsContract.CommonDataKinds.Phone.TYPE,
                ContactsContract.CommonDataKinds.Phone.STARRED,
            ),
            null,
            null,
            "${ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME} ASC",
        )?.use { cursor ->
            val idIdx = cursor.getColumnIndexOrThrow(ContactsContract.CommonDataKinds.Phone.CONTACT_ID)
            val nameIdx = cursor.getColumnIndexOrThrow(ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME)
            val numIdx = cursor.getColumnIndexOrThrow(ContactsContract.CommonDataKinds.Phone.NUMBER)
            val typeIdx = cursor.getColumnIndexOrThrow(ContactsContract.CommonDataKinds.Phone.TYPE)
            val starIdx = cursor.getColumnIndexOrThrow(ContactsContract.CommonDataKinds.Phone.STARRED)

            while (cursor.moveToNext() && map.size < limit) {
                val cid = cursor.getString(idIdx) ?: continue
                val name = cursor.getString(nameIdx) ?: "Unknown"
                val num = cursor.getString(numIdx) ?: continue
                val typeLabel = ContactsContract.CommonDataKinds.Phone.getTypeLabel(
                    context.resources,
                    cursor.getInt(typeIdx),
                    "Mobile",
                ).toString()
                val starred = cursor.getInt(starIdx) == 1

                val existing = map.getOrPut(cid) {
                    JSONObject().apply {
                        put("id", cid)
                        put("displayName", name)
                        put("phoneNumbers", JSONArray())
                        put("starred", starred)
                    }
                }
                existing.getJSONArray("phoneNumbers").put(
                    JSONObject().apply {
                        put("number", num)
                        put("typeLabel", typeLabel)
                    },
                )
            }
        }
        map.values.forEach { arr.put(it) }
        return arr
    }

    fun queryCallLogs(limit: Int = 80): JSONArray {
        val arr = JSONArray()
        if (!hasPermission(Manifest.permission.READ_CALL_LOG)) return arr
        try {
            context.contentResolver.query(
                CallLog.Calls.CONTENT_URI,
                arrayOf(
                    CallLog.Calls._ID,
                    CallLog.Calls.NUMBER,
                    CallLog.Calls.CACHED_NAME,
                    CallLog.Calls.TYPE,
                    CallLog.Calls.DATE,
                    CallLog.Calls.DURATION,
                ),
                null,
                null,
                "${CallLog.Calls.DATE} DESC",
            )?.use { c ->
                val idIdx = c.getColumnIndexOrThrow(CallLog.Calls._ID)
                val numIdx = c.getColumnIndexOrThrow(CallLog.Calls.NUMBER)
                val nameIdx = c.getColumnIndexOrThrow(CallLog.Calls.CACHED_NAME)
                val typeIdx = c.getColumnIndexOrThrow(CallLog.Calls.TYPE)
                val dateIdx = c.getColumnIndexOrThrow(CallLog.Calls.DATE)
                val durIdx = c.getColumnIndexOrThrow(CallLog.Calls.DURATION)
                var count = 0
                while (c.moveToNext() && count < limit) {
                    val dir = when (c.getInt(typeIdx)) {
                        CallLog.Calls.INCOMING_TYPE -> "incoming"
                        CallLog.Calls.OUTGOING_TYPE -> "outgoing"
                        CallLog.Calls.REJECTED_TYPE -> "rejected"
                        else -> "missed"
                    }
                    arr.put(
                        JSONObject().apply {
                            put("id", c.getString(idIdx) ?: "$count")
                            put("number", c.getString(numIdx) ?: "Private")
                            c.getString(nameIdx)?.takeIf { it.isNotEmpty() }?.let { put("contactName", it) }
                            put("direction", dir)
                            put("timestamp", c.getLong(dateIdx))
                            put("durationSec", c.getLong(durIdx))
                        },
                    )
                    count++
                }
            }
        } catch (_: SecurityException) {
            // Permission denied
        }
        return arr
    }

    fun querySmsThreads(limit: Int = 50): JSONArray {
        val arr = JSONArray()
        if (!hasPermission(Manifest.permission.READ_SMS)) return arr
        val seen = LinkedHashMap<String, JSONObject>()
        try {
            context.contentResolver.query(
                Telephony.Sms.CONTENT_URI,
                arrayOf(
                    Telephony.Sms.THREAD_ID,
                    Telephony.Sms.ADDRESS,
                    Telephony.Sms.BODY,
                    Telephony.Sms.DATE,
                    Telephony.Sms.READ,
                ),
                null,
                null,
                "${Telephony.Sms.DATE} DESC",
            )?.use { c ->
                val thIdx = c.getColumnIndexOrThrow(Telephony.Sms.THREAD_ID)
                val addrIdx = c.getColumnIndexOrThrow(Telephony.Sms.ADDRESS)
                val bodyIdx = c.getColumnIndexOrThrow(Telephony.Sms.BODY)
                val dateIdx = c.getColumnIndexOrThrow(Telephony.Sms.DATE)
                val readIdx = c.getColumnIndexOrThrow(Telephony.Sms.READ)
                while (c.moveToNext() && seen.size < limit) {
                    val tid = c.getString(thIdx) ?: continue
                    if (seen.containsKey(tid)) continue
                    seen[tid] = JSONObject().apply {
                        put("threadId", tid)
                        put("address", c.getString(addrIdx) ?: "Unknown")
                        put("snippet", c.getString(bodyIdx) ?: "")
                        put("timestamp", c.getLong(dateIdx))
                        put("unreadCount", if (c.getInt(readIdx) == 0) 1 else 0)
                    }
                }
            }
        } catch (_: SecurityException) {
            // Denied
        }
        seen.values.forEach { arr.put(it) }
        return arr
    }

    fun querySmsMessages(threadId: String, limit: Int = 60): JSONArray {
        val arr = JSONArray()
        if (!hasPermission(Manifest.permission.READ_SMS)) return arr
        try {
            context.contentResolver.query(
                Telephony.Sms.CONTENT_URI,
                arrayOf(
                    Telephony.Sms._ID,
                    Telephony.Sms.THREAD_ID,
                    Telephony.Sms.ADDRESS,
                    Telephony.Sms.BODY,
                    Telephony.Sms.DATE,
                    Telephony.Sms.TYPE,
                ),
                "${Telephony.Sms.THREAD_ID} = ?",
                arrayOf(threadId),
                "${Telephony.Sms.DATE} ASC",
            )?.use { c ->
                val idIdx = c.getColumnIndexOrThrow(Telephony.Sms._ID)
                val addrIdx = c.getColumnIndexOrThrow(Telephony.Sms.ADDRESS)
                val bodyIdx = c.getColumnIndexOrThrow(Telephony.Sms.BODY)
                val dateIdx = c.getColumnIndexOrThrow(Telephony.Sms.DATE)
                val typeIdx = c.getColumnIndexOrThrow(Telephony.Sms.TYPE)
                var count = 0
                while (c.moveToNext() && count < limit) {
                    val msgType = c.getInt(typeIdx)
                    val outgoing = msgType != Telephony.Sms.MESSAGE_TYPE_INBOX
                    arr.put(
                        JSONObject().apply {
                            put("id", c.getString(idIdx) ?: "$count")
                            put("threadId", threadId)
                            put("address", c.getString(addrIdx) ?: "")
                            put("body", c.getString(bodyIdx) ?: "")
                            put("timestamp", c.getLong(dateIdx))
                            put("direction", if (outgoing) "outgoing" else "incoming")
                            put("status", if (outgoing) "sent" else "received")
                        },
                    )
                    count++
                }
            }
        } catch (_: SecurityException) {
            // Denied
        }
        return arr
    }

    fun sendSms(address: String, body: String): Result<Unit> {
        if (!hasPermission(Manifest.permission.SEND_SMS)) {
            return Result.failure(SecurityException("SEND_SMS permission not granted on Android"))
        }
        return try {
            val smsManager = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                context.getSystemService(SmsManager::class.java)
            } else {
                @Suppress("DEPRECATION")
                SmsManager.getDefault()
            }
            val parts = smsManager.divideMessage(body)
            if (parts.size > 1) {
                smsManager.sendMultipartTextMessage(address, null, parts, null, null)
            } else {
                smsManager.sendTextMessage(address, null, body, null, null)
            }
            Result.success(Unit)
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    fun placeCall(number: String): Result<Unit> {
        val clean = number.trim()
        if (clean.isEmpty()) return Result.failure(IllegalArgumentException("Empty phone number"))
        val uri = Uri.fromParts("tel", clean, null)
        return if (ContextCompat.checkSelfPermission(context, Manifest.permission.CALL_PHONE) == PackageManager.PERMISSION_GRANTED) {
            val tm = context.getSystemService(Context.TELECOM_SERVICE) as TelecomManager
            try {
                tm.placeCall(uri, null)
                Result.success(Unit)
            } catch (se: SecurityException) {
                Result.failure(se)
            } catch (t: Throwable) {
                Result.failure(t)
            }
        } else {
            // Fall back to ACTION_DIAL if CALL_PHONE isn't granted
            val intent = Intent(Intent.ACTION_DIAL, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(intent)
            Result.success(Unit)
        }
    }

    fun isDefaultDialer(): Boolean {
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val rm = context.getSystemService(RoleManager::class.java)
                rm?.isRoleHeld(RoleManager.ROLE_DIALER) == true
            } else {
                val tm = context.getSystemService(Context.TELECOM_SERVICE) as TelecomManager
                tm.defaultDialerPackage == context.packageName
            }
        } catch (_: Exception) {
            false
        }
    }

    fun lookupContactName(number: String?): String? {
        val clean = number?.trim().orEmpty()
        if (clean.isEmpty() || clean.equals("Unknown", ignoreCase = true) || clean.equals("Private", ignoreCase = true)) {
            return null
        }
        if (!hasPermission(Manifest.permission.READ_CONTACTS)) return null
        return try {
            val uri = Uri.withAppendedPath(ContactsContract.PhoneLookup.CONTENT_FILTER_URI, Uri.encode(clean))
            context.contentResolver.query(
                uri,
                arrayOf(ContactsContract.PhoneLookup.DISPLAY_NAME),
                null,
                null,
                null,
            )?.use { c ->
                if (c.moveToFirst()) c.getString(0)?.takeIf { it.isNotBlank() } else null
            }
        } catch (_: Exception) {
            null
        }
    }

    @Suppress("DEPRECATION")
    @SuppressLint("MissingPermission")
    fun acceptIncomingCallFallback(): Result<Unit> {
        if (!hasPermission(Manifest.permission.ANSWER_PHONE_CALLS)) {
            return Result.failure(SecurityException("ANSWER_PHONE_CALLS permission not granted"))
        }
        return try {
            val tm = context.getSystemService(Context.TELECOM_SERVICE) as TelecomManager
            tm.acceptRingingCall()
            Result.success(Unit)
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    @Suppress("DEPRECATION")
    @SuppressLint("MissingPermission")
    fun endOrRejectCallFallback(): Result<Unit> {
        if (!hasPermission(Manifest.permission.ANSWER_PHONE_CALLS)) {
            return Result.failure(SecurityException("ANSWER_PHONE_CALLS permission not granted"))
        }
        return try {
            val tm = context.getSystemService(Context.TELECOM_SERVICE) as TelecomManager
            val ok = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) tm.endCall() else false
            if (ok) Result.success(Unit) else Result.failure(IllegalStateException("No active call or TelecomManager.endCall() rejected"))
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    @Suppress("DEPRECATION")
    fun setMicMuteFallback(mute: Boolean): Result<Unit> {
        return try {
            val am = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
            am.isMicrophoneMute = mute
            Result.success(Unit)
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }

    @Suppress("DEPRECATION")
    fun setAudioRouteFallback(route: String): Result<Unit> {
        return try {
            val am = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val targetType = when (route) {
                    "speaker" -> AudioDeviceInfo.TYPE_BUILTIN_SPEAKER
                    "bluetooth" -> AudioDeviceInfo.TYPE_BLUETOOTH_SCO
                    "wired_headset" -> AudioDeviceInfo.TYPE_WIRED_HEADSET
                    else -> AudioDeviceInfo.TYPE_BUILTIN_EARPIECE
                }
                val dev = am.availableCommunicationDevices.firstOrNull { it.type == targetType }
                if (dev != null) {
                    am.setCommunicationDevice(dev)
                } else {
                    am.isSpeakerphoneOn = route == "speaker"
                }
            } else {
                am.isSpeakerphoneOn = route == "speaker"
            }
            Result.success(Unit)
        } catch (t: Throwable) {
            Result.failure(t)
        }
    }
}
