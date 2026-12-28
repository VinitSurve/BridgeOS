/**
 * Bounded, zero-persistence Web Audio API 16 kHz mono s16le PCM bridge
 * for cross-network WebRTC cellular call audio (`calls.audio_frame`).
 */
export class WebRtcCallAudioClient {
  private rxCtx: AudioContext | null = null;
  private nextPlayTime = 0;
  private txStream: MediaStream | null = null;
  private txCtx: AudioContext | null = null;
  private txProcessor: ScriptProcessorNode | null = null;
  private txSeq = 0;
  private txPending = new Uint8Array(0);

  playDownlinkFrame(pcmB64: string): void {
    if (!pcmB64) return;
    const bin = atob(pcmB64);
    const len = bin.length - (bin.length % 2);
    if (len <= 0) return;

    if (!this.rxCtx) {
      this.rxCtx = new AudioContext({ sampleRate: 16000 });
      this.nextPlayTime = this.rxCtx.currentTime + 0.04;
    }
    if (this.rxCtx.state === "suspended") {
      void this.rxCtx.resume();
    }

    const samples = len / 2;
    const buf = this.rxCtx.createBuffer(1, samples, 16000);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < samples; i++) {
      const lo = bin.charCodeAt(i * 2);
      const hi = bin.charCodeAt(i * 2 + 1);
      let s = (hi << 8) | lo;
      if (s >= 0x8000) s -= 0x10000;
      ch[i] = s / 32768.0;
    }

    // Bounded jitter buffer: if >160ms ahead, snap forward to prevent unbounded latency
    const now = this.rxCtx.currentTime;
    if (this.nextPlayTime < now) {
      this.nextPlayTime = now + 0.02;
    } else if (this.nextPlayTime - now > 0.16) {
      return; // drop oldest excess frame
    }

    const src = this.rxCtx.createBufferSource();
    src.buffer = buf;
    src.connect(this.rxCtx.destination);
    src.start(this.nextPlayTime);
    this.nextPlayTime += buf.duration;
  }

  async startMicUplink(
    onFrame: (seq: number, tsMs: number, pcmB64: string) => void,
  ): Promise<void> {
    this.stopMicUplink();
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        sampleRate: 16000,
        echoCancellation: true,
        noiseSuppression: true,
      },
    });
    this.txStream = stream;
    const ctx = new AudioContext({ sampleRate: 16000 });
    this.txCtx = ctx;
    const src = ctx.createMediaStreamSource(stream);
    const proc = ctx.createScriptProcessor(1024, 1, 1);
    this.txProcessor = proc;

    proc.onaudioprocess = (ev) => {
      const input = ev.inputBuffer.getChannelData(0);
      const pcm = new Uint8Array(input.length * 2);
      for (let i = 0; i < input.length; i++) {
        const clamped = Math.max(-1, Math.min(1, input[i] ?? 0));
        const s = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
        const v = Math.round(s);
        pcm[i * 2] = v & 0xff;
        pcm[i * 2 + 1] = (v >> 8) & 0xff;
      }
      const merged = new Uint8Array(this.txPending.length + pcm.length);
      merged.set(this.txPending, 0);
      merged.set(pcm, this.txPending.length);

      let offset = 0;
      while (offset + 640 <= merged.length) {
        const slice = merged.subarray(offset, offset + 640);
        let bin = "";
        for (let i = 0; i < slice.length; i++) bin += String.fromCharCode(slice[i] ?? 0);
        onFrame(this.txSeq++, Date.now(), btoa(bin));
        offset += 640;
      }
      this.txPending = merged.subarray(offset);
    };

    src.connect(proc);
    proc.connect(ctx.destination);
  }

  stopMicUplink(): void {
    this.txProcessor?.disconnect();
    this.txProcessor = null;
    void this.txCtx?.close();
    this.txCtx = null;
    this.txStream?.getTracks().forEach((t) => t.stop());
    this.txStream = null;
    this.txPending = new Uint8Array(0);
  }

  stop(): void {
    this.stopMicUplink();
    void this.rxCtx?.close();
    this.rxCtx = null;
    this.nextPlayTime = 0;
  }
}
