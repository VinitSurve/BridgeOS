import { spawn } from "node:child_process";
import {
  canonicalJson,
  generateIdentityKeyPair,
  randomNonceB64,
  signData,
} from "../packages/crypto/dist/index.js";

async function signSignal(params) {
  const nonce = params.nonce ?? randomNonceB64();
  const timestamp = params.timestamp ?? Date.now();
  const body = canonicalJson({
    v: 1,
    type: params.type,
    senderId: params.senderId,
    targetId: params.targetId,
    timestamp,
    nonce,
    payload: params.payload,
  });
  const signatureB64 = await signData(params.privateKey, body);
  return JSON.stringify({
    v: 1,
    type: params.type,
    senderId: params.senderId,
    ...(params.targetId ? { targetId: params.targetId } : {}),
    ...(params.publicKeySpkiB64 ? { publicKeySpkiB64: params.publicKeySpkiB64 } : {}),
    timestamp,
    nonce,
    payload: params.payload,
    signatureB64,
  });
}

async function runLiveWorkerE2E() {
  const proc = spawn(
    "pnpm",
    [
      "--filter",
      "@bridgeos/worker",
      "exec",
      "wrangler",
      "dev",
      "--port",
      "8798",
      "--show-interactive-dev-session=false",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );

  let ready = false;
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 500));
    try {
      const r = await fetch("http://127.0.0.1:8798/health");
      if (r.ok) {
        ready = true;
        break;
      }
    } catch {}
  }
  if (!ready) {
    proc.kill("SIGKILL");
    throw new Error("wrangler dev failed to start");
  }

  try {
    const mac = await generateIdentityKeyPair();
    const android = await generateIdentityKeyPair();
    const room = "e2e-room-12345678";

    const macWs = new WebSocket(`ws://127.0.0.1:8798/rooms/${room}/ws`);
    const androidWs = new WebSocket(`ws://127.0.0.1:8798/rooms/${room}/ws`);

    await Promise.all([
      new Promise((res, rej) => {
        macWs.onopen = res;
        macWs.onerror = rej;
      }),
      new Promise((res, rej) => {
        androidWs.onopen = res;
        androidWs.onerror = rej;
      }),
    ]);

    const macMsgs = [];
    const androidMsgs = [];
    macWs.onmessage = (e) => macMsgs.push(JSON.parse(String(e.data)));
    androidWs.onmessage = (e) => androidMsgs.push(JSON.parse(String(e.data)));

    const macReg = await signSignal({
      type: "register",
      senderId: "mac-e2e-1",
      publicKeySpkiB64: mac.publicKeySpkiB64,
      payload: { role: "desktop" },
      privateKey: mac.privateKey,
    });
    const androidReg = await signSignal({
      type: "register",
      senderId: "android-e2e-1",
      publicKeySpkiB64: android.publicKeySpkiB64,
      payload: { role: "phone" },
      privateKey: android.privateKey,
    });

    macWs.send(macReg);
    androidWs.send(androidReg);
    await new Promise((r) => setTimeout(r, 300));

    if (!macMsgs.some((m) => m.type === "registered")) throw new Error("Mac failed to register");
    if (!androidMsgs.some((m) => m.type === "registered")) throw new Error("Android failed to register");

    // Test real WebSocket relay over SQLite Durable Object
    const offerMsg = await signSignal({
      type: "relay",
      senderId: "mac-e2e-1",
      targetId: "android-e2e-1",
      payload: { kind: "rtc.offer", sdp: "v=0\r\no=- 123 2 IN IP4 127.0.0.1\r\n" },
      privateKey: mac.privateKey,
    });
    macWs.send(offerMsg);
    await new Promise((r) => setTimeout(r, 300));

    if (!androidMsgs.some((m) => m.type === "relayed" && m.payload?.kind === "rtc.offer")) {
      throw new Error("Android did not receive relayed WebRTC offer");
    }

    // Replay attack over live WebSocket must be blocked
    macWs.send(offerMsg);
    await new Promise((r) => setTimeout(r, 200));
    if (!macMsgs.some((m) => m.type === "error" && m.code === "replayed_nonce")) {
      throw new Error("Replay attack was not blocked by live Durable Object");
    }

    console.log("LIVE_WORKER_WS_E2E_PASSED");
    macWs.close();
    androidWs.close();
  } finally {
    proc.kill("SIGTERM");
  }
}

runLiveWorkerE2E().catch((err) => {
  console.error(err);
  process.exit(1);
});
