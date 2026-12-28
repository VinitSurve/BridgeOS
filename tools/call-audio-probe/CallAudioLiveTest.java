import android.content.AttributionSource;
import android.content.Context;
import android.content.ContextWrapper;
import android.media.AudioAttributes;
import android.media.AudioDeviceInfo;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioRecord;
import android.media.AudioTrack;
import android.media.MediaRecorder;
import android.os.Build;
import android.os.Looper;
import java.io.FileDescriptor;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.PrintStream;
import java.lang.reflect.Constructor;
import java.lang.reflect.Field;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;

/**
 * Independent BridgeOS diagnostic helper for Android 13+ shell-tier audio (uid 2000).
 *
 * Modes (NO audio content is ever saved or retained):
 * - --mic-loopback : Non-cellular diagnostic testing uid=2000 AudioRecord(MIC) +
 *                    AudioTrack(USAGE_MEDIA) with silent track writes (measures RMS/peak,
 *                    routed devices, audio session IDs, underrun counts, errors).
 * - --watch-call   : Passive listener waiting for MODE_IN_CALL. Tests initializing
 *                    CALL_AUDIO_INTERCEPTION downlink/uplink APIs and collects downlink
 *                    RMS/peak & session metrics. NEVER injects uplink audio.
 * - --uplink-live  : Explicit opt-in only. Pipes stdin 16 kHz mono 16-bit PCM into
 *                    getCallUplinkInjectionAudioTrack during an active call.
 */
public final class CallAudioLiveTest {
    private static final String SHELL_PKG = "com.android.shell";
    private static final int RATE = 16000;
    private static final int CHUNK_BYTES = 640; // 20 ms mono 16-bit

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
            return AudioManager.class.getMethod(name, types).invoke(am, args);
        } catch (InvocationTargetException e) {
            throw e.getCause() != null ? e.getCause() : e;
        }
    }

    private static String routedStr(AudioDeviceInfo d) {
        return d == null ? "null" : (d.getType() + ":" + d.getProductName());
    }

    private static double rmsDbfs(byte[] pcm, int len) {
        int samples = len / 2;
        if (samples <= 0) return -120.0;
        double sumSq = 0.0;
        for (int i = 0; i + 1 < len; i += 2) {
            short s = (short) ((pcm[i] & 0xff) | (pcm[i + 1] << 8));
            double n = s / 32768.0;
            sumSq += n * n;
        }
        double rms = Math.sqrt(sumSq / samples);
        return rms > 1e-9 ? 20.0 * Math.log10(rms) : -120.0;
    }

    private static int peakAbs(byte[] pcm, int len) {
        int peak = 0;
        for (int i = 0; i + 1 < len; i += 2) {
            short s = (short) ((pcm[i] & 0xff) | (pcm[i + 1] << 8));
            int a = Math.abs((int) s);
            if (a > peak) peak = a;
        }
        return peak;
    }

    private static void runMicLoopback(AudioManager am, Context ctx, AudioFormat fmtIn, AudioFormat fmtOut, PrintStream log) throws Exception {
        log.println("[LOOPBACK] Starting non-cellular uid=2000 diagnostic (4s, silent output track, no audio stored)");
        int minIn = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
        int minOut = AudioTrack.getMinBufferSize(RATE, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT);

        AudioRecord rec = new AudioRecord.Builder()
            .setContext(ctx)
            .setAudioSource(MediaRecorder.AudioSource.MIC)
            .setAudioFormat(fmtIn)
            .setBufferSizeInBytes(Math.max(minIn * 2, CHUNK_BYTES * 8))
            .build();
        AudioTrack trk = new AudioTrack.Builder()
            .setAudioAttributes(new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build())
            .setAudioFormat(fmtOut)
            .setBufferSizeInBytes(Math.max(minOut * 2, CHUNK_BYTES * 8))
            .setTransferMode(AudioTrack.MODE_STREAM)
            .build();

        log.println("[LOOPBACK] recState=" + rec.getState() + " recSession=" + rec.getAudioSessionId()
            + " trkState=" + trk.getState() + " trkSession=" + trk.getAudioSessionId()
            + " mode=" + am.getMode());

        rec.startRecording();
        trk.play();

        byte[] inBuf = new byte[CHUNK_BYTES];
        byte[] silenceBuf = new byte[CHUNK_BYTES];
        long reads = 0, nonZero = 0, writes = 0, writeErrs = 0;
        int maxPeak = 0;
        long start = System.currentTimeMillis();
        long lastLog = start;
        while (System.currentTimeMillis() - start < 4000) {
            int n = rec.read(inBuf, 0, inBuf.length);
            if (n > 0) {
                reads++;
                int p = peakAbs(inBuf, n);
                if (p > maxPeak) maxPeak = p;
                if (p > 5) nonZero++;
            } else if (n < 0) {
                log.println("[LOOPBACK] readError=" + n);
                break;
            }
            int w = trk.write(silenceBuf, 0, silenceBuf.length, AudioTrack.WRITE_NON_BLOCKING);
            if (w > 0) writes++;
            else if (w < 0) writeErrs++;

            long now = System.currentTimeMillis();
            if (now - lastLog >= 1000) {
                log.printf("[LOOPBACK] mode=%d reads=%d nonZero=%d peak=%d rms=%.1f dBFS writes=%d writeErrs=%d underruns=%d recRouted=%s trkRouted=%s%n",
                    am.getMode(), reads, nonZero, maxPeak, rmsDbfs(inBuf, Math.max(0, n)),
                    writes, writeErrs, trk.getUnderrunCount(),
                    routedStr(rec.getRoutedDevice()), routedStr(trk.getRoutedDevice()));
                lastLog = now;
            }
        }
        int underruns = trk.getUnderrunCount();
        rec.stop();
        rec.release();
        trk.stop();
        trk.release();
        log.printf("[LOOPBACK] DONE reads=%d nonZero=%d maxPeak=%d writes=%d writeErrs=%d underruns=%d%n",
            reads, nonZero, maxPeak, writes, writeErrs, underruns);
    }

    private static AudioRecord openDownlink(AudioManager am, Context ctx, AudioFormat fmtIn, PrintStream log) {
        try {
            AudioRecord rec = (AudioRecord) invoke(am, "getCallDownlinkExtractionAudioRecord",
                new Class<?>[]{AudioFormat.class}, new Object[]{fmtIn});
            if (rec != null && rec.getState() == AudioRecord.STATE_INITIALIZED) {
                rec.startRecording();
                if (rec.getRecordingState() == AudioRecord.RECORDSTATE_RECORDING) {
                    log.println("[CALL] downlink=REDIRECTED state=" + rec.getState()
                        + " session=" + rec.getAudioSessionId()
                        + " routed=" + routedStr(rec.getRoutedDevice()));
                    return rec;
                }
            }
            if (rec != null) rec.release();
        } catch (Throwable t) {
            log.println("[CALL] downlink REDIRECTED failed: " + t.getClass().getSimpleName() + ": " + t.getMessage());
        }
        int min = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
        int[] sources = {MediaRecorder.AudioSource.VOICE_DOWNLINK, MediaRecorder.AudioSource.VOICE_CALL};
        String[] names = {"VOICE_DOWNLINK", "VOICE_CALL"};
        for (int i = 0; i < sources.length; i++) {
            try {
                AudioRecord rec = new AudioRecord.Builder()
                    .setContext(ctx)
                    .setAudioSource(sources[i])
                    .setAudioFormat(fmtIn)
                    .setBufferSizeInBytes(Math.max(min * 2, CHUNK_BYTES * 8))
                    .build();
                if (rec.getState() == AudioRecord.STATE_INITIALIZED) {
                    rec.startRecording();
                    if (rec.getRecordingState() == AudioRecord.RECORDSTATE_RECORDING) {
                        log.println("[CALL] downlink=" + names[i] + " state=" + rec.getState()
                            + " session=" + rec.getAudioSessionId()
                            + " routed=" + routedStr(rec.getRoutedDevice()));
                        return rec;
                    }
                }
                rec.release();
            } catch (Throwable t) {
                log.println("[CALL] downlink " + names[i] + " failed: " + t.getClass().getSimpleName() + ": " + t.getMessage());
            }
        }
        return null;
    }

    public static void main(String[] args) {
        final FileOutputStream pcmOut = new FileOutputStream(FileDescriptor.out);
        final PrintStream log = System.err;
        System.setOut(log);

        boolean loopback = false;
        boolean watchOnly = true;
        boolean uplinkLive = false;
        int waitSec = 60;
        for (int i = 0; i < args.length; i++) {
            if ("--mic-loopback".equals(args[i])) loopback = true;
            else if ("--watch-call".equals(args[i])) { watchOnly = true; uplinkLive = false; }
            else if ("--uplink-live".equals(args[i])) { watchOnly = false; uplinkLive = true; }
            else if ("--wait".equals(args[i]) && i + 1 < args.length) {
                waitSec = Integer.parseInt(args[++i]);
            }
        }

        try {
            if (Looper.myLooper() == null) Looper.prepareMainLooper();
            Context ctx = new ShellCtx(createSystemContext());
            Constructor<AudioManager> amCtor = AudioManager.class.getDeclaredConstructor(Context.class);
            amCtor.setAccessible(true);
            AudioManager am = amCtor.newInstance(ctx);

            AudioFormat fmtIn = new AudioFormat.Builder()
                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .setSampleRate(RATE)
                .setChannelMask(AudioFormat.CHANNEL_IN_MONO)
                .build();
            AudioFormat fmtOut = new AudioFormat.Builder()
                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .setSampleRate(RATE)
                .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                .build();

            log.println("[POC] uid=" + android.os.Process.myUid() + " sdk=" + Build.VERSION.SDK_INT
                + " model=" + Build.MODEL + " mode=" + am.getMode());

            if (loopback) {
                runMicLoopback(am, ctx, fmtIn, fmtOut, log);
                return;
            }

            log.println("[CALL] passive=" + watchOnly + " uplinkLive=" + uplinkLive
                + " waiting for MODE_IN_CALL (up to " + waitSec + "s)...");
            long deadline = System.currentTimeMillis() + (waitSec * 1000L);
            while (am.getMode() != AudioManager.MODE_IN_CALL && System.currentTimeMillis() < deadline) {
                Thread.sleep(250);
            }
            int mode = am.getMode();
            log.println("[CALL] audioMode=" + mode);
            if (mode != AudioManager.MODE_IN_CALL) {
                log.println("[CALL] TIMEOUT: no MODE_IN_CALL detected within " + waitSec + "s");
                System.exit(2);
            }

            // Test uplink factory initialization (do NOT write audio in passive watch-call mode)
            AudioTrack trk = null;
            try {
                trk = (AudioTrack) invoke(am, "getCallUplinkInjectionAudioTrack",
                    new Class<?>[]{AudioFormat.class}, new Object[]{fmtOut});
                log.println("[CALL] uplinkInit=OK state=" + trk.getState()
                    + " session=" + trk.getAudioSessionId()
                    + " routed=" + routedStr(trk.getRoutedDevice()));
            } catch (Throwable t) {
                log.println("[CALL] uplinkInit=ERROR(" + t.getClass().getSimpleName() + ": " + t.getMessage() + ")");
            }

            final AudioRecord rec = openDownlink(am, ctx, fmtIn, log);
            if (rec == null) {
                log.println("[CALL] ERROR: no downlink AudioRecord available");
                if (trk != null) trk.release();
                System.exit(3);
            }

            final boolean[] running = {true};
            if (uplinkLive && trk != null && trk.getState() == AudioTrack.STATE_INITIALIZED) {
                final AudioTrack activeTrk = trk;
                activeTrk.play();
                Thread ul = new Thread(() -> {
                    byte[] buf = new byte[CHUNK_BYTES];
                    long writes = 0, writeErrs = 0, nonZero = 0;
                    int kept = 0;
                    long lastLog = System.currentTimeMillis();
                    try {
                        InputStream in = System.in;
                        while (running[0]) {
                            int n = in.read(buf, kept, buf.length - kept);
                            if (n < 0) break;
                            int total = kept + n;
                            int whole = total - (total % 2);
                            if (whole > 0) {
                                int w = activeTrk.write(buf, 0, whole, AudioTrack.WRITE_NON_BLOCKING);
                                if (w > 0) writes++;
                                else if (w < 0) writeErrs++;
                                if (peakAbs(buf, whole) > 5) nonZero++;
                                long now = System.currentTimeMillis();
                                if (now - lastLog >= 1000) {
                                    log.printf("[CALL:UL] writes=%d writeErrs=%d nonZero=%d underruns=%d peak=%d rms=%.1f dBFS routed=%s%n",
                                        writes, writeErrs, nonZero, activeTrk.getUnderrunCount(),
                                        peakAbs(buf, whole), rmsDbfs(buf, whole), routedStr(activeTrk.getRoutedDevice()));
                                    lastLog = now;
                                }
                            }
                            kept = total - whole;
                            if (kept > 0) buf[0] = buf[whole];
                        }
                    } catch (IOException ignored) {
                    } finally {
                        log.println("[CALL:UL] stopped writes=" + writes + " writeErrs=" + writeErrs + " nonZero=" + nonZero);
                    }
                }, "poc-uplink");
                ul.setDaemon(true);
                ul.start();
            } else if (trk != null) {
                log.println("[CALL] passive watch-call mode: uplink AudioTrack initialized & released without writing audio.");
                trk.release();
                trk = null;
            }

            byte[] dlBuf = new byte[CHUNK_BYTES];
            long reads = 0, readErrs = 0, nonZero = 0;
            int maxPeak = 0;
            long lastLog = System.currentTimeMillis();
            int callEndTicks = 0;
            while (running[0]) {
                int n = rec.read(dlBuf, 0, dlBuf.length);
                if (n > 0) {
                    reads++;
                    int p = peakAbs(dlBuf, n);
                    if (p > maxPeak) maxPeak = p;
                    if (p > 5) nonZero++;
                    if (uplinkLive) {
                        pcmOut.write(dlBuf, 0, n);
                        pcmOut.flush();
                    }
                    long now = System.currentTimeMillis();
                    if (now - lastLog >= 1000) {
                        log.printf("[CALL:DL] mode=%d reads=%d readErrs=%d nonZero=%d peak=%d rms=%.1f dBFS routed=%s%n",
                            am.getMode(), reads, readErrs, nonZero, p, rmsDbfs(dlBuf, n), routedStr(rec.getRoutedDevice()));
                        lastLog = now;
                    }
                } else if (n < 0) {
                    readErrs++;
                    log.println("[CALL:DL] readError=" + n);
                    break;
                } else {
                    Thread.sleep(10);
                }
                if (am.getMode() != AudioManager.MODE_IN_CALL) {
                    if (++callEndTicks > 25) {
                        log.println("[CALL] left MODE_IN_CALL (" + am.getMode() + "), stopping.");
                        break;
                    }
                } else {
                    callEndTicks = 0;
                }
            }
            running[0] = false;
            rec.stop();
            rec.release();
            if (trk != null) {
                trk.stop();
                trk.release();
            }
            log.printf("[CALL] DONE reads=%d readErrs=%d nonZero=%d maxPeak=%d%n", reads, readErrs, nonZero, maxPeak);
        } catch (Throwable t) {
            log.println("[POC] FATAL=" + t.getClass().getName() + ": " + t.getMessage());
            System.exit(1);
        }
    }
}
