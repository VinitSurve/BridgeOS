package dev.bridgeos.app.comms;
import android.content.AttributionSource;
import android.content.Context;
import android.content.ContextWrapper;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioRecord;
import android.media.AudioTrack;
import android.os.Build;
import android.os.Looper;
import java.io.BufferedReader;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStreamReader;
import java.lang.reflect.Constructor;
import java.lang.reflect.Field;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * BridgeOS BRCA v1 authenticated framed cellular-audio helper (uid 2000).
 *
 * SECURITY:
 * - Experimental elevated mode (UID 2000 + Android 13+ CALL_AUDIO_INTERCEPTION).
 * - Binds loopback ONLY (127.0.0.1). Requires ephemeral 256-bit HMAC-SHA256 token
 *   passed once over stdin (never in process args).
 * - Zero arbitrary shell execution. Fixed 20-byte header, max payload 640 bytes.
 * - Uplink injection is DISABLED by default; requires BOTH --mode live-duplex
 *   AND --confirm-uplink AND active MODE_IN_CALL.
 * - Never stores or persists PCM audio.
 */
public final class BridgeCallAudioHelper {
    private static final byte[] MAGIC = {'B', 'R', 'C', 'A'};
    private static final byte VERSION = 1;
    private static final byte TYPE_AUDIO_DL = 1;
    private static final byte TYPE_AUDIO_UL = 2;
    private static final byte TYPE_AUTH_CHALLENGE = 3;
    private static final byte TYPE_AUTH_RESPONSE = 4;
    private static final byte TYPE_AUTH_OK = 5;
    private static final byte TYPE_PING = 6;
    private static final byte TYPE_CLOSE = 8;

    private static final int RATE = 16000;
    private static final int CHUNK_BYTES = 640; // 20 ms @ 16 kHz mono s16le
    private static final int MAX_PAYLOAD = CHUNK_BYTES;
    private static final int MAX_QUEUE_FRAMES = 4; // 80 ms bounded queue

    private static final class Frame {
        final byte type;
        final int seq;
        final long tsMs;
        final byte[] payload;
        Frame(byte type, int seq, long tsMs, byte[] payload) {
            this.type = type;
            this.seq = seq;
            this.tsMs = tsMs;
            this.payload = payload;
        }
    }

    private static final class ShellCtx extends ContextWrapper {
        ShellCtx(Context base) { super(base); }
        @Override public String getPackageName() { return "com.android.shell"; }
        @Override public String getOpPackageName() { return "com.android.shell"; }
        @Override public Context getApplicationContext() { return this; }
        @Override public AttributionSource getAttributionSource() {
            if (Build.VERSION.SDK_INT >= 31) {
                return new AttributionSource.Builder(2000).setPackageName("com.android.shell").build();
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

    private static byte[] hmacSha256(String tokenHex, byte[] nonce, String role) throws Exception {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(tokenHex.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
        mac.update("BRCA-v1:".getBytes(StandardCharsets.UTF_8));
        mac.update(nonce);
        mac.update(role.getBytes(StandardCharsets.UTF_8));
        return mac.doFinal();
    }

    private static void writeFrame(DataOutputStream out, byte type, int seq, long tsMs, byte[] payload, int len) throws IOException {
        synchronized (out) {
            out.write(MAGIC);
            out.writeByte(VERSION);
            out.writeByte(type);
            out.writeShort(len);
            out.writeInt(seq);
            out.writeLong(tsMs);
            if (len > 0 && payload != null) {
                out.write(payload, 0, len);
            }
            out.flush();
        }
    }

    private static Frame readFrame(DataInputStream in) throws IOException {
        byte[] magic = new byte[4];
        in.readFully(magic);
        if (magic[0] != MAGIC[0] || magic[1] != MAGIC[1] || magic[2] != MAGIC[2] || magic[3] != MAGIC[3]) {
            throw new IOException("Invalid BRCA magic");
        }
        int ver = in.readUnsignedByte();
        if (ver != VERSION) throw new IOException("Unsupported BRCA version: " + ver);
        byte type = in.readByte();
        int len = in.readUnsignedShort();
        if (len > MAX_PAYLOAD) throw new IOException("Payload exceeds max bound: " + len);
        int seq = in.readInt();
        long tsMs = in.readLong();
        byte[] payload = new byte[len];
        if (len > 0) in.readFully(payload);
        return new Frame(type, seq, tsMs, payload);
    }

    private static String routedStr(android.media.AudioDeviceInfo d) {
        return d == null ? "null" : (d.getType() + ":" + d.getProductName());
    }

    private static String modeName(int mode) {
        switch (mode) {
            case AudioManager.MODE_NORMAL: return "MODE_NORMAL(0)";
            case AudioManager.MODE_RINGTONE: return "MODE_RINGTONE(1)";
            case AudioManager.MODE_IN_CALL: return "MODE_IN_CALL(2)";
            case AudioManager.MODE_IN_COMMUNICATION: return "MODE_IN_COMMUNICATION(3)";
            default: return "MODE(" + mode + ")";
        }
    }

    private static void offerBounded(ArrayBlockingQueue<Frame> q, Frame f, AtomicLong dropped, AtomicLong peakDepth) {
        if (!q.offer(f)) {
            q.poll(); // drop oldest to prevent unbounded latency
            dropped.incrementAndGet();
            q.offer(f);
        }
        long sz = q.size();
        long prev;
        while (sz > (prev = peakDepth.get())) {
            if (peakDepth.compareAndSet(prev, sz)) break;
        }
    }

    public static void main(String[] args) {
        int port = 28199;
        String mode = "passive";
        boolean confirmUplink = false;
        for (int i = 0; i < args.length; i++) {
            if ("--port".equals(args[i]) && i + 1 < args.length) port = Integer.parseInt(args[++i]);
            else if ("--mode".equals(args[i]) && i + 1 < args.length) mode = args[++i];
            else if ("--confirm-uplink".equals(args[i])) confirmUplink = true;
        }

        if ("live-duplex".equals(mode) && !confirmUplink) {
            System.err.println("[BRCA] REFUSED: live-duplex requires explicit --confirm-uplink.");
            System.exit(4);
        }

        try {
            BufferedReader stdinReader = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
            String token = stdinReader.readLine();
            if (token == null || token.trim().length() < 32) {
                System.err.println("[BRCA] ERROR: missing ephemeral session token on stdin");
                System.exit(5);
            }
            token = token.trim();

            if (Looper.myLooper() == null) Looper.prepareMainLooper();
            Context ctx = new ShellCtx(createSystemContext());
            Constructor<AudioManager> amCtor = AudioManager.class.getDeclaredConstructor(Context.class);
            amCtor.setAccessible(true);
            AudioManager am = amCtor.newInstance(ctx);

            try (ServerSocket ss = new ServerSocket(port, 1, InetAddress.getByName("127.0.0.1"))) {
                ss.setSoTimeout(30000);
                System.err.println("[BRCA] READY port=" + port + " uid=" + android.os.Process.myUid() + " mode=" + mode);
                try (Socket sock = ss.accept()) {
                    sock.setTcpNoDelay(true);
                    DataInputStream in = new DataInputStream(sock.getInputStream());
                    DataOutputStream out = new DataOutputStream(sock.getOutputStream());

                    // Mutual HMAC-SHA256 authentication
                    byte[] nonce = new byte[32];
                    new SecureRandom().nextBytes(nonce);
                    writeFrame(out, TYPE_AUTH_CHALLENGE, 0, System.currentTimeMillis(), nonce, nonce.length);
                    Frame resp = readFrame(in);
                    if (resp.type != TYPE_AUTH_RESPONSE) {
                        throw new SecurityException("Expected AUTH_RESPONSE");
                    }
                    byte[] expected = hmacSha256(token, nonce, "mac-client");
                    if (!MessageDigest.isEqual(expected, resp.payload)) {
                        throw new SecurityException("HMAC authentication failed");
                    }
                    writeFrame(out, TYPE_AUTH_OK, 0, System.currentTimeMillis(), null, 0);
                    System.err.println("[BRCA] AUTH_OK mode=" + mode);

                    if ("synthetic-test".equals(mode)) {
                        runSyntheticLoopback(in, out);
                    } else if ("phase-a".equals(mode)) {
                        runPhaseA(in, out);
                    } else if ("phase-b".equals(mode)) {
                        runPhaseB(in, out);
                    } else {
                        runCallMode(am, in, out, "live-duplex".equals(mode));
                    }
                }
            }
            System.exit(0);
        } catch (Throwable t) {
            System.err.println("[BRCA] ERROR: " + t.getClass().getSimpleName() + ": " + t.getMessage());
            System.exit(1);
        }
    }

    private static void runSyntheticLoopback(DataInputStream in, DataOutputStream out) throws IOException {
        long ulFrames = 0, dlFrames = 0, seqGaps = 0;
        int expectedSeq = 0;
        long maxTransitMs = 0;
        while (true) {
            Frame f;
            try {
                f = readFrame(in);
            } catch (EOFException e) {
                break;
            }
            long now = System.currentTimeMillis();
            if (f.type == TYPE_CLOSE) {
                writeFrame(out, TYPE_CLOSE, (int) dlFrames, now, null, 0);
                break;
            }
            if (f.type == TYPE_PING) {
                writeFrame(out, TYPE_PING, f.seq, f.tsMs, null, 0);
                continue;
            }
            if (f.type == TYPE_AUDIO_UL) {
                if (ulFrames > 0 && f.seq != expectedSeq) seqGaps++;
                expectedSeq = f.seq + 1;
                ulFrames++;
                long transit = Math.max(0, now - f.tsMs);
                if (transit > maxTransitMs) maxTransitMs = transit;
                // Echo bounded frame back as synthetic DL (zero cellular API touched)
                writeFrame(out, TYPE_AUDIO_DL, f.seq, now, f.payload, f.payload.length);
                dlFrames++;
            }
        }
        System.err.printf("[BRCA:SYNTH] DONE ulFrames=%d dlFrames=%d seqGaps=%d maxTransitMs=%d%n",
            ulFrames, dlFrames, seqGaps, maxTransitMs);
    }

    // Phase A: Mac mic -> BRCA -> Android helper (NO cellular uplink opened or written)
    private static void runPhaseA(DataInputStream in, DataOutputStream out) throws IOException {
        long ulFrames = 0, seqGaps = 0, nonZero = 0;
        int expectedSeq = -1;
        int maxPeak = 0;
        long maxTransitMs = 0;
        while (true) {
            Frame f;
            try {
                f = readFrame(in);
            } catch (EOFException e) {
                break;
            }
            long now = System.currentTimeMillis();
            if (f.type == TYPE_CLOSE) {
                writeFrame(out, TYPE_CLOSE, (int) ulFrames, now, null, 0);
                break;
            }
            if (f.type == TYPE_PING) {
                writeFrame(out, TYPE_PING, f.seq, f.tsMs, null, 0);
                continue;
            }
            if (f.type == TYPE_AUDIO_UL) {
                if (expectedSeq >= 0 && f.seq != expectedSeq) seqGaps++;
                expectedSeq = f.seq + 1;
                ulFrames++;
                long transit = Math.max(0, now - f.tsMs);
                if (transit > maxTransitMs) maxTransitMs = transit;
                int p = 0;
                for (int i = 0; i + 1 < f.payload.length; i += 2) {
                    short s = (short) ((f.payload[i] & 0xff) | (f.payload[i + 1] << 8));
                    int a = Math.abs((int) s);
                    if (a > p) p = a;
                }
                if (p > maxPeak) maxPeak = p;
                if (p > 5) nonZero++;
            }
        }
        System.err.printf("[BRCA:PHASE-A] DONE ulFrames=%d nonZero=%d maxPeak=%d seqGaps=%d maxTransitMs=%d (cellular uplink untouched)%n",
            ulFrames, nonZero, maxPeak, seqGaps, maxTransitMs);
    }

    // Phase B: Android synthetic 440Hz downlink -> BRCA -> Mac speakers (NO cellular call)
    private static void runPhaseB(DataInputStream in, DataOutputStream out) throws IOException {
        int totalFrames = 100; // 2.0 s @ 20 ms/frame
        byte[] buf = new byte[CHUNK_BYTES];
        int sampleIdx = 0;
        for (int seq = 0; seq < totalFrames; seq++) {
            for (int i = 0; i < CHUNK_BYTES / 2; i++) {
                short s = (short) (Math.sin(2.0 * Math.PI * 440.0 * sampleIdx / RATE) * 4000.0);
                buf[i * 2] = (byte) (s & 0xff);
                buf[i * 2 + 1] = (byte) ((s >> 8) & 0xff);
                sampleIdx++;
            }
            writeFrame(out, TYPE_AUDIO_DL, seq, System.currentTimeMillis(), buf, CHUNK_BYTES);
            try { Thread.sleep(20); } catch (InterruptedException ignored) { break; }
        }
        writeFrame(out, TYPE_CLOSE, totalFrames, System.currentTimeMillis(), null, 0);
        System.err.printf("[BRCA:PHASE-B] DONE dlSent=%d%n", totalFrames);
    }

    private static void runCallMode(AudioManager am, DataInputStream in, DataOutputStream out, boolean allowUplink) {
        AudioRecord rec = null;
        AudioTrack trk = null;
        AtomicBoolean running = new AtomicBoolean(true);
        AtomicLong dlReads = new AtomicLong(0);
        AtomicLong dlErrs = new AtomicLong(0);
        AtomicLong dlDropped = new AtomicLong(0);
        AtomicLong ulDropped = new AtomicLong(0);
        AtomicLong ulQueuePeak = new AtomicLong(0);
        AtomicLong ulWrites = new AtomicLong(0);
        AtomicLong ulWriteErrs = new AtomicLong(0);
        AtomicLong seqGaps = new AtomicLong(0);
        ArrayBlockingQueue<Frame> ulQueue = new ArrayBlockingQueue<>(MAX_QUEUE_FRAMES);
        String[] reason = {"normal_exit"};
        int dlSeq = 0;
        try {
            int lastMode = am.getMode();
            if (lastMode != AudioManager.MODE_IN_CALL) {
                reason[0] = "no_active_call";
                System.err.println("[BRCA:CALL] No active MODE_IN_CALL (mode=" + modeName(lastMode) + "), closing cleanly.");
                writeFrame(out, TYPE_CLOSE, 0, System.currentTimeMillis(), null, 0);
                return;
            }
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

            // Proven downlink capture (read-only path)
            rec = (AudioRecord) invoke(am, "getCallDownlinkExtractionAudioRecord",
                new Class<?>[]{AudioFormat.class}, new Object[]{fmtIn});
            rec.startRecording();
            if (rec.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING) {
                reason[0] = "dl_start_failed";
                throw new IllegalStateException("Downlink AudioRecord failed to start");
            }
            System.err.println("[BRCA:CALL] DL_OK session=" + rec.getAudioSessionId() + " routed=" + routedStr(rec.getRoutedDevice()));

            if (allowUplink) {
                trk = (AudioTrack) invoke(am, "getCallUplinkInjectionAudioTrack",
                    new Class<?>[]{AudioFormat.class}, new Object[]{fmtOut});
                trk.play();
                System.err.println("[BRCA:CALL] UL_OK session=" + trk.getAudioSessionId() + " routed=" + routedStr(trk.getRoutedDevice()));
                final AudioTrack activeTrk = trk;
                Thread ulWriter = new Thread(() -> {
                    while (running.get()) {
                        try {
                            Frame f = ulQueue.poll(100, java.util.concurrent.TimeUnit.MILLISECONDS);
                            if (f == null) continue;
                            int w = activeTrk.write(f.payload, 0, f.payload.length, AudioTrack.WRITE_NON_BLOCKING);
                            if (w > 0) ulWrites.incrementAndGet();
                            else if (w < 0) ulWriteErrs.incrementAndGet();
                        } catch (InterruptedException ignored) {
                            break;
                        }
                    }
                }, "brca-ul-writer");
                ulWriter.setDaemon(true);
                ulWriter.start();
            }

            Thread rxThread = new Thread(() -> {
                int expectedSeq = -1;
                try {
                    while (running.get()) {
                        Frame f = readFrame(in);
                        if (f.type == TYPE_CLOSE) {
                            reason[0] = "client_close";
                            running.set(false);
                            break;
                        }
                        if (f.type == TYPE_PING) {
                            writeFrame(out, TYPE_PING, f.seq, f.tsMs, null, 0);
                            continue;
                        }
                        if (f.type == TYPE_AUDIO_UL && allowUplink) {
                            if (expectedSeq >= 0 && f.seq != expectedSeq) seqGaps.incrementAndGet();
                            expectedSeq = f.seq + 1;
                            offerBounded(ulQueue, f, ulDropped, ulQueuePeak);
                        }
                    }
                } catch (IOException ignored) {
                    if (running.get()) reason[0] = "client_disconnect";
                    running.set(false);
                }
            }, "brca-rx");
            rxThread.setDaemon(true);
            rxThread.start();

            byte[] dlBuf = new byte[CHUNK_BYTES];
            int callEndTicks = 0;
            while (running.get()) {
                int n = rec.read(dlBuf, 0, dlBuf.length);
                if (n > 0) {
                    dlReads.incrementAndGet();
                    try {
                        writeFrame(out, TYPE_AUDIO_DL, dlSeq++, System.currentTimeMillis(), dlBuf, n);
                    } catch (IOException e) {
                        dlDropped.incrementAndGet();
                        reason[0] = "dl_transport_io_error";
                        break;
                    }
                } else if (n < 0) {
                    dlErrs.incrementAndGet();
                    reason[0] = "dl_read_error_" + n;
                    System.err.println("[BRCA:CALL] DL readError=" + n);
                    break;
                }
                int nowMode = am.getMode();
                if (nowMode != lastMode) {
                    System.err.println("[BRCA:CALL] mode transition: " + modeName(lastMode) + " -> " + modeName(nowMode));
                    lastMode = nowMode;
                }
                if (nowMode != AudioManager.MODE_IN_CALL) {
                    if (++callEndTicks > 25) {
                        reason[0] = "mode_left_in_call";
                        break;
                    }
                } else {
                    callEndTicks = 0;
                }
            }
        } catch (Throwable t) {
            reason[0] = "exception_" + t.getClass().getSimpleName();
            System.err.println("[BRCA:CALL] ERROR: " + t.getClass().getSimpleName() + ": " + t.getMessage());
        } finally {
            running.set(false);
            System.err.printf("[BRCA:CALL] DONE dlReads=%d dlSent=%d dlErrs=%d dlDrop=%d ulWrites=%d ulErrs=%d ulDrop=%d ulQueuePeak=%d seqGaps=%d underruns=%d reason=%s%n",
                dlReads.get(), dlSeq, dlErrs.get(), dlDropped.get(),
                ulWrites.get(), ulWriteErrs.get(), ulDropped.get(), ulQueuePeak.get(),
                seqGaps.get(), trk != null ? trk.getUnderrunCount() : 0, reason[0]);
            if (rec != null) {
                try { rec.stop(); } catch (Throwable ignored) {}
                try { rec.release(); } catch (Throwable ignored) {}
            }
            if (trk != null) {
                try { trk.stop(); } catch (Throwable ignored) {}
                try { trk.release(); } catch (Throwable ignored) {}
            }
            try { writeFrame(out, TYPE_CLOSE, 0, System.currentTimeMillis(), null, 0); } catch (Throwable ignored) {}
            System.err.println("[BRCA:CALL] resources released cleanly.");
        }
    }
}
