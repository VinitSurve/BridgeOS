export interface ParsedVideoPacket {
  flags: number;
  isCodecConfig: boolean;
  isKeyFrame: boolean;
  ptsUs: number;
  width: number;
  height: number;
  payload: Uint8Array;
}

export interface H264DecoderMetrics {
  width: number;
  height: number;
  receivedFps: number;
  fps: number;
  renderedFps: number;
  bitrateBps: number;
  framesReceived: number;
  framesDecoded: number;
  framesRendered: number;
  framesDropped: number;
  hasFirstFrame: boolean;
  queueDepth: number;
  decodeTimeMs: number;
  codec: string;
  recoveryCount: number;
  lastDiagnostic: string;
}

const MAGIC_0 = 0x42; // 'B'
const MAGIC_1 = 0x52; // 'R'
const STREAM_VERSION = 0x01;
const FLAG_CODEC_CONFIG = 0x01;
const FLAG_KEY_FRAME = 0x02;
const HEADER_BYTES = 16;

function bytesEqual(a: Uint8Array | null, b: Uint8Array | null): boolean {
  if (!a || !b) return false;
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function parseH264Packet(packet: Uint8Array): ParsedVideoPacket | null {
  if (packet.byteLength <= HEADER_BYTES) return null;
  if (packet[0] !== MAGIC_0 || packet[1] !== MAGIC_1 || packet[2] !== STREAM_VERSION) {
    return null;
  }
  const flags = packet[3] ?? 0;
  const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
  const ptsHigh = view.getUint32(4, false);
  const ptsLow = view.getUint32(8, false);
  const ptsUs = ptsHigh * 4_294_967_296 + ptsLow;
  const width = view.getUint16(12, false);
  const height = view.getUint16(14, false);
  return {
    flags,
    isCodecConfig: (flags & FLAG_CODEC_CONFIG) !== 0,
    isKeyFrame: (flags & FLAG_KEY_FRAME) !== 0,
    ptsUs,
    width,
    height,
    payload: packet.subarray(HEADER_BYTES),
  };
}

export function extractAnnexBNalUnits(annexB: Uint8Array): Uint8Array[] {
  const nals: Uint8Array[] = [];
  const len = annexB.byteLength;

  const findStartCode = (from: number): { index: number; scLen: number } | null => {
    for (let p = from; p + 2 < len; p++) {
      if (annexB[p] === 0 && annexB[p + 1] === 0) {
        if (p + 3 < len && annexB[p + 2] === 0 && annexB[p + 3] === 1) {
          return { index: p, scLen: 4 };
        }
        if (annexB[p + 2] === 1) {
          return { index: p, scLen: 3 };
        }
      }
    }
    return null;
  };

  let cur = findStartCode(0);
  if (!cur) {
    return len > 0 ? [annexB] : [];
  }
  while (cur) {
    const start = cur.index + cur.scLen;
    const next = findStartCode(start);
    const end = next ? next.index : len;
    if (end > start) {
      nals.push(annexB.subarray(start, end));
    }
    cur = next;
  }
  return nals;
}

export function buildAvccDescription(
  sps: Uint8Array,
  pps: Uint8Array,
): { codec: string; description: Uint8Array } {
  const profile = (sps[1] ?? 0x42).toString(16).padStart(2, "0");
  const compat = (sps[2] ?? 0x00).toString(16).padStart(2, "0");
  const level = (sps[3] ?? 0x1f).toString(16).padStart(2, "0");
  const codec = `avc1.${profile}${compat}${level}`;

  const desc = new Uint8Array(11 + sps.byteLength + pps.byteLength);
  let off = 0;
  desc[off++] = 1; // configurationVersion
  desc[off++] = sps[1] ?? 0x42; // AVCProfileIndication
  desc[off++] = sps[2] ?? 0x00; // profile_compatibility
  desc[off++] = sps[3] ?? 0x1f; // AVCLevelIndication
  desc[off++] = 0xff; // 4-byte NALU lengthSizeMinusOne = 3
  desc[off++] = 0xe1; // numOfSequenceParameterSets = 1
  desc[off++] = (sps.byteLength >> 8) & 0xff;
  desc[off++] = sps.byteLength & 0xff;
  desc.set(sps, off);
  off += sps.byteLength;
  desc[off++] = 1; // numOfPictureParameterSets = 1
  desc[off++] = (pps.byteLength >> 8) & 0xff;
  desc[off++] = pps.byteLength & 0xff;
  desc.set(pps, off);

  return { codec, description: desc };
}

export function toAvccSample(nals: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const n of nals) total += 4 + n.byteLength;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  let off = 0;
  for (const n of nals) {
    view.setUint32(off, n.byteLength, false);
    off += 4;
    out.set(n, off);
    off += n.byteLength;
  }
  return out;
}

export class H264CanvasDecoder {
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private snapshotCanvas: HTMLCanvasElement | null = null;
  private decoder: VideoDecoder | null = null;
  private sps: Uint8Array | null = null;
  private pps: Uint8Array | null = null;
  private configuredSps: Uint8Array | null = null;
  private configuredPps: Uint8Array | null = null;
  private configuredCodec = "";
  private configuredW = 0;
  private configuredH = 0;
  private waitingForKey = true;
  private lastKeyframeReqAt = 0;
  private recoveryCount = 0;
  private lastDiagnostic = "Idle";

  private framesReceived = 0;
  private framesDecoded = 0;
  private framesRendered = 0;
  private framesDropped = 0;
  private statReceived = 0;
  private statDecoded = 0;
  private statRendered = 0;
  private statBytes = 0;
  private statWindowStart = performance.now();
  private lastMetricsEmitAt = 0;
  private metricsTimer: ReturnType<typeof setInterval> | null = null;

  private onMetrics: (m: H264DecoderMetrics) => void;
  private onRequestKeyframe: () => void;

  constructor(opts: {
    onMetrics: (m: H264DecoderMetrics) => void;
    onRequestKeyframe: () => void;
  }) {
    this.onMetrics = opts.onMetrics;
    this.onRequestKeyframe = opts.onRequestKeyframe;
  }

  isAttachedCanvas(canvas: HTMLCanvasElement | null): boolean {
    return this.canvas === canvas;
  }

  attachCanvas(canvas: HTMLCanvasElement | null): void {
    if (this.canvas === canvas) return;
    if (canvas === null && this.canvas && this.canvas.width > 0 && this.canvas.height > 0 && typeof document !== "undefined") {
      if (!this.snapshotCanvas) {
        this.snapshotCanvas = document.createElement("canvas");
      }
      this.snapshotCanvas.width = this.canvas.width;
      this.snapshotCanvas.height = this.canvas.height;
      this.snapshotCanvas.getContext("2d", { alpha: false })?.drawImage(this.canvas, 0, 0);
    }
    this.canvas = canvas;
    this.ctx = canvas ? canvas.getContext("2d", { alpha: false, desynchronized: true }) : null;
    if (canvas && this.ctx && this.snapshotCanvas && this.framesRendered > 0) {
      if (
        canvas.width !== this.snapshotCanvas.width ||
        canvas.height !== this.snapshotCanvas.height
      ) {
        canvas.width = this.snapshotCanvas.width;
        canvas.height = this.snapshotCanvas.height;
      }
      this.ctx.drawImage(this.snapshotCanvas, 0, 0, canvas.width, canvas.height);
    }
  }

  pushPacket(raw: Uint8Array): void {
    if (typeof VideoDecoder === "undefined") return;
    const pkt = parseH264Packet(raw);
    if (!pkt) return;

    const nals = extractAnnexBNalUnits(pkt.payload);
    if (nals.length === 0) return;

    const sliceNals: Uint8Array[] = [];
    let hasIdr = pkt.isKeyFrame;

    for (const nal of nals) {
      const nalType = (nal[0] ?? 0) & 0x1f;
      if (nalType === 7) {
        this.sps = nal.slice();
      } else if (nalType === 8) {
        this.pps = nal.slice();
      } else {
        if (nalType === 5) hasIdr = true;
        sliceNals.push(nal);
      }
    }

    // Only reconfigure if decoder is uninitialized/closed OR SPS/PPS/resolution actually changed
    if (this.sps && this.pps) {
      const configChanged =
        !this.decoder ||
        this.decoder.state !== "configured" ||
        this.configuredW !== pkt.width ||
        this.configuredH !== pkt.height ||
        !bytesEqual(this.configuredSps, this.sps) ||
        !bytesEqual(this.configuredPps, this.pps);
      if (configChanged) {
        this.configureDecoder(this.sps, this.pps, pkt.width, pkt.height);
      }
    }

    if (sliceNals.length === 0) return;
    this.framesReceived++;
    this.statReceived++;

    if (!this.decoder || this.decoder.state !== "configured") {
      this.lastDiagnostic = "Waiting for SPS/PPS codec configuration";
      this.maybeRequestKeyframe();
      return;
    }

    if (this.waitingForKey) {
      if (!hasIdr) {
        this.framesDropped++;
        this.lastDiagnostic = "Waiting for IDR keyframe before decoding P-frames";
        this.maybeRequestKeyframe();
        return;
      }
      this.waitingForKey = false;
      this.lastDiagnostic = "Decoding active";
    }

    // Drop stale non-key delta frames if decoder queue builds up
    if (this.decoder.decodeQueueSize > 3 && !hasIdr) {
      this.framesDropped++;
      return;
    }

    try {
      const sample = toAvccSample(sliceNals);
      this.statBytes += sample.byteLength;
      this.decoder.decode(
        new EncodedVideoChunk({
          type: hasIdr ? "key" : "delta",
          timestamp: pkt.ptsUs,
          data: sample,
        }),
      );
    } catch (err) {
      this.recoveryCount++;
      this.lastDiagnostic = `Decode exception (${String(err)}); resetting decoder`;
      this.resetAndRecover();
    }
  }

  reset(): void {
    try {
      if (this.decoder && this.decoder.state !== "closed") {
        this.decoder.close();
      }
    } catch {
      // ignore
    }
    if (this.metricsTimer !== null) {
      clearInterval(this.metricsTimer);
      this.metricsTimer = null;
    }
    this.decoder = null;
    this.snapshotCanvas = null;
    this.sps = null;
    this.pps = null;
    this.configuredSps = null;
    this.configuredPps = null;
    this.configuredCodec = "";
    this.configuredW = 0;
    this.configuredH = 0;
    this.waitingForKey = true;
    this.framesReceived = 0;
    this.framesDecoded = 0;
    this.framesRendered = 0;
    this.framesDropped = 0;
    this.statReceived = 0;
    this.statDecoded = 0;
    this.statRendered = 0;
    this.statBytes = 0;
    this.lastMetricsEmitAt = 0;
    this.recoveryCount = 0;
    this.lastDiagnostic = "Idle";
  }

  private emitMetricsSnapshot(mode: "window" | "first" | "idle_tick"): void {
    const now = performance.now();
    if (mode === "idle_tick") {
      // Only decay FPS to 0 if no frame batch was emitted in the last 950ms
      if (now - this.lastMetricsEmitAt < 950) return;
    } else if (mode === "window") {
      if (now - this.statWindowStart < 500) return;
    }
    const elapsed = Math.max(250, now - this.statWindowStart);
    const sec = elapsed / 1000;
    this.onMetrics({
      width: this.configuredW,
      height: this.configuredH,
      receivedFps: Math.round(this.statReceived / sec),
      fps: Math.round(this.statDecoded / sec),
      renderedFps: Math.round(this.statRendered / sec),
      bitrateBps: Math.round((this.statBytes * 8) / sec),
      framesReceived: this.framesReceived,
      framesDecoded: this.framesDecoded,
      framesRendered: this.framesRendered,
      framesDropped: this.framesDropped,
      hasFirstFrame: this.framesRendered > 0,
      queueDepth: this.decoder?.decodeQueueSize ?? 0,
      decodeTimeMs: Math.round(elapsed / Math.max(1, this.statDecoded)),
      codec: this.configuredCodec,
      recoveryCount: this.recoveryCount,
      lastDiagnostic: this.lastDiagnostic,
    });
    this.statReceived = 0;
    this.statDecoded = 0;
    this.statRendered = 0;
    this.statBytes = 0;
    this.statWindowStart = now;
    this.lastMetricsEmitAt = now;
  }

  private resetAndRecover(): void {
    try {
      if (this.decoder && this.decoder.state !== "closed") {
        this.decoder.reset();
      }
    } catch {
      this.decoder = null;
    }
    this.configuredSps = null;
    this.configuredPps = null;
    this.waitingForKey = true;
    if (this.sps && this.pps && this.configuredW > 0 && this.configuredH > 0) {
      this.configureDecoder(this.sps, this.pps, this.configuredW, this.configuredH);
    }
    this.maybeRequestKeyframe();
  }

  private configureDecoder(sps: Uint8Array, pps: Uint8Array, width: number, height: number): void {
    const { codec, description } = buildAvccDescription(sps, pps);
    try {
      if (this.metricsTimer === null && typeof setInterval === "function") {
        this.metricsTimer = setInterval(() => {
          this.emitMetricsSnapshot("idle_tick");
        }, 1000);
      }
      if (!this.decoder || this.decoder.state === "closed") {
        this.decoder = new VideoDecoder({
          output: (frame: VideoFrame) => {
            try {
              this.framesDecoded++;
              this.statDecoded++;
              this.configuredW = frame.displayWidth;
              this.configuredH = frame.displayHeight;
              const c = this.canvas;
              if (c) {
                if (c.width !== frame.displayWidth || c.height !== frame.displayHeight) {
                  c.width = frame.displayWidth;
                  c.height = frame.displayHeight;
                  this.ctx = c.getContext("2d", { alpha: false, desynchronized: true });
                }
                if (this.ctx) {
                  this.ctx.drawImage(frame, 0, 0, c.width, c.height);
                  this.framesRendered++;
                  this.statRendered++;
                }
              } else if (typeof document !== "undefined") {
                if (!this.snapshotCanvas) {
                  this.snapshotCanvas = document.createElement("canvas");
                }
                if (
                  this.snapshotCanvas.width !== frame.displayWidth ||
                  this.snapshotCanvas.height !== frame.displayHeight
                ) {
                  this.snapshotCanvas.width = frame.displayWidth;
                  this.snapshotCanvas.height = frame.displayHeight;
                }
                this.snapshotCanvas
                  .getContext("2d", { alpha: false })
                  ?.drawImage(frame, 0, 0, frame.displayWidth, frame.displayHeight);
              }
              const wasFirst = this.framesRendered === 1;
              this.emitMetricsSnapshot(wasFirst ? "first" : "window");
            } finally {
              frame.close();
            }
          },
          error: (err: DOMException) => {
            this.recoveryCount++;
            this.lastDiagnostic = `VideoDecoder error (${err.message}); requesting keyframe`;
            this.resetAndRecover();
          },
        });
      }
      this.decoder.configure({
        codec,
        codedWidth: width,
        codedHeight: height,
        description,
        optimizeForLatency: true,
        hardwareAcceleration: "prefer-hardware",
      });
      this.configuredSps = sps.slice();
      this.configuredPps = pps.slice();
      this.configuredCodec = codec;
      this.configuredW = width;
      this.configuredH = height;
      this.waitingForKey = true;
      this.lastDiagnostic = `Configured ${codec} (${width}x${height})`;
    } catch (err) {
      this.recoveryCount++;
      this.lastDiagnostic = `Configure failed: ${String(err)}`;
    }
  }

  private maybeRequestKeyframe(): void {
    const now = Date.now();
    if (now - this.lastKeyframeReqAt > 1200) {
      this.lastKeyframeReqAt = now;
      this.onRequestKeyframe();
    }
  }
}
