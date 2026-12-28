import android.content.AttributionSource;
import android.content.Context;
import android.content.ContextWrapper;
import android.media.AudioDeviceInfo;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioRecord;
import android.media.AudioTrack;
import android.media.MediaRecorder;
import android.os.Build;
import android.os.Looper;
import java.lang.reflect.Constructor;
import java.lang.reflect.Field;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;

/**
 * Independent, read-only capability probe for BridgeOS.
 * Verifies shell UID 2000 identity, Telephony RX/TX AudioDeviceInfo presence,
 * Android 13+ CALL_AUDIO_INTERCEPTION APIs, and VOICE_DOWNLINK/VOICE_CALL
 * dry initialization under ADB shell (uid 2000).
 * Does NOT record audio, retain call content, or modify system settings.
 */
public final class CallAudioProbe {
    private static final String SHELL_PKG = "com.android.shell";
    private static final int SAMPLE_RATE = 16000;

    private static final class ShellCtx extends ContextWrapper {
        ShellCtx(Context base) { super(base); }
        @Override public String getPackageName() { return SHELL_PKG; }
        @Override public String getOpPackageName() { return SHELL_PKG; }
        @Override public Context getApplicationContext() { return this; }
        @Override public AttributionSource getAttributionSource() {
            if (Build.VERSION.SDK_INT >= 31) {
                return new AttributionSource.Builder(2000).setPackageName(SHELL_PKG).build();
            }
            return super.getAttributionSource();
        }
    }

    private static Context createSystemContext() throws Exception {
        Class<?> at = Class.forName("android.app.ActivityThread");
        Constructor<?> ctor = at.getDeclaredConstructor();
        ctor.setAccessible(true);
        Object thread = ctor.newInstance();
        Field fCur = at.getDeclaredField("sCurrentActivityThread");
        fCur.setAccessible(true);
        fCur.set(null, thread);
        Field fSys = at.getDeclaredField("mSystemThread");
        fSys.setAccessible(true);
        fSys.setBoolean(thread, true);
        Method mCtx = at.getDeclaredMethod("getSystemContext");
        mCtx.setAccessible(true);
        return (Context) mCtx.invoke(thread);
    }

    private static Object invoke(AudioManager am, String name, Class<?>[] types, Object[] args) throws Throwable {
        try {
            Method m = AudioManager.class.getMethod(name, types);
            return m.invoke(am, args);
        } catch (InvocationTargetException e) {
            throw e.getCause() != null ? e.getCause() : e;
        }
    }

    private static String describeDevices(AudioDeviceInfo[] devs) {
        StringBuilder sb = new StringBuilder();
        boolean hasTelephony = false;
        for (AudioDeviceInfo d : devs) {
            if (sb.length() > 0) sb.append(',');
            sb.append(d.getType()).append(':').append(d.getProductName());
            if (d.getType() == AudioDeviceInfo.TYPE_TELEPHONY) {
                hasTelephony = true;
            }
        }
        return "hasTelephony=" + hasTelephony + " [" + sb + "]";
    }

    public static void main(String[] args) {
        try {
            if (Looper.myLooper() == null) Looper.prepareMainLooper();
            System.out.println("sdk=" + Build.VERSION.SDK_INT + " model=" + Build.MODEL + " uid=" + android.os.Process.myUid());

            Context ctx = new ShellCtx(createSystemContext());
            Constructor<AudioManager> amCtor = AudioManager.class.getDeclaredConstructor(Context.class);
            amCtor.setAccessible(true);
            AudioManager am = amCtor.newInstance(ctx);
            System.out.println("audioMode=" + am.getMode() + " (IN_CALL=" + AudioManager.MODE_IN_CALL + ")");

            // 0. Check Telephony RX (input) and TX (output) devices
            try {
                AudioDeviceInfo[] inputs = am.getDevices(AudioManager.GET_DEVICES_INPUTS);
                AudioDeviceInfo[] outputs = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS);
                System.out.println("inputs=" + describeDevices(inputs));
                System.out.println("outputs=" + describeDevices(outputs));
            } catch (Throwable t) {
                System.out.println("devices=ERROR(" + t.getClass().getSimpleName() + ": " + t.getMessage() + ")");
            }

            // 1. Check isPstnCallAudioInterceptable()
            try {
                Object res = invoke(am, "isPstnCallAudioInterceptable", new Class<?>[0], new Object[0]);
                System.out.println("isPstnCallAudioInterceptable=" + res);
            } catch (Throwable t) {
                System.out.println("isPstnCallAudioInterceptable=ERROR(" + t.getClass().getSimpleName() + ": " + t.getMessage() + ")");
            }

            AudioFormat fmtIn = new AudioFormat.Builder()
                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .setSampleRate(SAMPLE_RATE)
                .setChannelMask(AudioFormat.CHANNEL_IN_MONO)
                .build();
            AudioFormat fmtOut = new AudioFormat.Builder()
                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .setSampleRate(SAMPLE_RATE)
                .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                .build();

            // 2. Dry check downlink extraction factory
            try {
                AudioRecord rec = (AudioRecord) invoke(am, "getCallDownlinkExtractionAudioRecord",
                    new Class<?>[]{AudioFormat.class}, new Object[]{fmtIn});
                System.out.println("downlinkExtraction=OK(state=" + rec.getState() + ")");
                rec.release();
            } catch (Throwable t) {
                System.out.println("downlinkExtraction=RESULT(" + t.getClass().getSimpleName() + ": " + t.getMessage() + ")");
            }

            // 3. Dry check uplink injection factory
            try {
                AudioTrack trk = (AudioTrack) invoke(am, "getCallUplinkInjectionAudioTrack",
                    new Class<?>[]{AudioFormat.class}, new Object[]{fmtOut});
                System.out.println("uplinkInjection=OK(state=" + trk.getState() + ")");
                trk.release();
            } catch (Throwable t) {
                System.out.println("uplinkInjection=RESULT(" + t.getClass().getSimpleName() + ": " + t.getMessage() + ")");
            }

            // 4. Dry check shell-tier VOICE_DOWNLINK and VOICE_CALL AudioRecord
            int minBuf = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
            int[] sources = {MediaRecorder.AudioSource.VOICE_DOWNLINK, MediaRecorder.AudioSource.VOICE_CALL};
            String[] names = {"VOICE_DOWNLINK", "VOICE_CALL"};
            for (int i = 0; i < sources.length; i++) {
                try {
                    AudioRecord rec = new AudioRecord.Builder()
                        .setContext(ctx)
                        .setAudioSource(sources[i])
                        .setAudioFormat(fmtIn)
                        .setBufferSizeInBytes(Math.max(minBuf * 2, SAMPLE_RATE))
                        .build();
                    System.out.println(names[i] + "=OK(state=" + rec.getState() + ")");
                    rec.release();
                } catch (Throwable t) {
                    System.out.println(names[i] + "=ERROR(" + t.getClass().getSimpleName() + ": " + t.getMessage() + ")");
                }
            }
        } catch (Throwable t) {
            System.out.println("FATAL=" + t.getClass().getName() + ": " + t.getMessage());
            System.exit(1);
        }
    }
}
