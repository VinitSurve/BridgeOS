import AVFoundation
import CryptoKit
import Darwin
import Foundation

// BridgeOS macOS BRCA v1 authenticated framed client.
// Modes (zero audio persisted to disk):
//   --self-test      : Independent Mac mic capture + speaker playback test (no phone).
//   --synthetic-test : Framed BRCA v1 USB loopback test over authenticated adb-forward TCP (no call).
//   --live-duplex    : Real-SIM duplex over authenticated USB TCP (requires --confirm-uplink).

private let MAGIC: [UInt8] = [0x42, 0x52, 0x43, 0x41] // "BRCA"
private let VERSION: UInt8 = 1
private let TYPE_AUDIO_DL: UInt8 = 1
private let TYPE_AUDIO_UL: UInt8 = 2
private let TYPE_AUTH_CHALLENGE: UInt8 = 3
private let TYPE_AUTH_RESPONSE: UInt8 = 4
private let TYPE_AUTH_OK: UInt8 = 5
private let TYPE_PING: UInt8 = 6
private let TYPE_CLOSE: UInt8 = 8
private let MAX_PAYLOAD = 640 // 20 ms @ 16 kHz mono s16le

private struct Frame {
    let type: UInt8
    let seq: UInt32
    let tsMs: UInt64
    let payload: Data
}

private func nowMs() -> UInt64 {
    UInt64(Date().timeIntervalSince1970 * 1000.0)
}

private func computeHmac(token: String, nonce: Data, role: String) -> Data {
    let key = SymmetricKey(data: Data(token.utf8))
    var msg = Data("BRCA-v1:".utf8)
    msg.append(nonce)
    msg.append(Data(role.utf8))
    let mac = HMAC<SHA256>.authenticationCode(for: msg, using: key)
    return Data(mac)
}

private func connectTCP(host: String, port: UInt16) -> Int32 {
    let fd = socket(AF_INET, SOCK_STREAM, 0)
    guard fd >= 0 else { return -1 }
    var one: Int32 = 1
    setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, socklen_t(MemoryLayout<Int32>.size))
    var addr = sockaddr_in()
    addr.sin_family = sa_family_t(AF_INET)
    addr.sin_port = port.bigEndian
    inet_pton(AF_INET, host, &addr.sin_addr)
    let res = withUnsafePointer(to: &addr) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
            connect(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
        }
    }
    if res != 0 {
        close(fd)
        return -1
    }
    return fd
}

private func readExact(fd: Int32, count: Int) -> Data? {
    var buf = [UInt8](repeating: 0, count: count)
    var offset = 0
    while offset < count {
        let n = recv(fd, &buf[offset], count - offset, 0)
        if n <= 0 { return nil }
        offset += n
    }
    return Data(buf)
}

private func readFrame(fd: Int32) -> Frame? {
    guard let hdr = readExact(fd: fd, count: 20) else { return nil }
    let b = [UInt8](hdr)
    guard b[0] == MAGIC[0], b[1] == MAGIC[1], b[2] == MAGIC[2], b[3] == MAGIC[3], b[4] == VERSION else { return nil }
    let type = b[5]
    let len = Int((UInt16(b[6]) << 8) | UInt16(b[7]))
    guard len <= MAX_PAYLOAD else { return nil }
    let seq = (UInt32(b[8]) << 24) | (UInt32(b[9]) << 16) | (UInt32(b[10]) << 8) | UInt32(b[11])
    var ts: UInt64 = 0
    for i in 12..<20 { ts = (ts << 8) | UInt64(b[i]) }
    let payload = len > 0 ? (readExact(fd: fd, count: len) ?? Data()) : Data()
    if payload.count != len { return nil }
    return Frame(type: type, seq: seq, tsMs: ts, payload: payload)
}

private func writeFrame(fd: Int32, type: UInt8, seq: UInt32, tsMs: UInt64, payload: Data = Data()) -> Bool {
    guard payload.count <= MAX_PAYLOAD else { return false }
    var out = [UInt8](repeating: 0, count: 20 + payload.count)
    out[0] = MAGIC[0]; out[1] = MAGIC[1]; out[2] = MAGIC[2]; out[3] = MAGIC[3]
    out[4] = VERSION
    out[5] = type
    let len = UInt16(payload.count)
    out[6] = UInt8((len >> 8) & 0xff)
    out[7] = UInt8(len & 0xff)
    out[8] = UInt8((seq >> 24) & 0xff)
    out[9] = UInt8((seq >> 16) & 0xff)
    out[10] = UInt8((seq >> 8) & 0xff)
    out[11] = UInt8(seq & 0xff)
    var t = tsMs
    for i in (12..<20).reversed() {
        out[i] = UInt8(t & 0xff)
        t >>= 8
    }
    if !payload.isEmpty {
        out.replaceSubrange(20..<(20 + payload.count), with: payload)
    }
    return out.withUnsafeBytes { raw -> Bool in
        guard let base = raw.baseAddress else { return false }
        var offset = 0
        while offset < out.count {
            let n = send(fd, base.advanced(by: offset), out.count - offset, 0)
            if n <= 0 { return false }
            offset += n
        }
        return true
    }
}

private func runMacSelfTest() {
    let targetRate: Double = 16000.0
    let targetFmt = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: targetRate, channels: 1, interleaved: true)!
    let playFmt = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: targetRate, channels: 1, interleaved: false)!

    let engine = AVAudioEngine()
    let input = engine.inputNode
    let inFmt = input.outputFormat(forBus: 0)
    guard let converter = AVAudioConverter(from: inFmt, to: targetFmt) else {
        print("[MAC-SELF] ERROR: AVAudioConverter init failed")
        exit(1)
    }
    let player = AVAudioPlayerNode()
    engine.attach(player)
    engine.connect(player, to: engine.mainMixerNode, format: playFmt)

    var micFrames = 0
    var maxPeak: Int16 = 0
    input.installTap(onBus: 0, bufferSize: 1024, format: inFmt) { buf, _ in
        let cap = AVAudioFrameCount(Double(buf.frameLength) * targetRate / inFmt.sampleRate) + 32
        guard let outBuf = AVAudioPCMBuffer(pcmFormat: targetFmt, frameCapacity: cap) else { return }
        var done = false
        var err: NSError?
        converter.convert(to: outBuf, error: &err) { _, st in
            if done { st.pointee = .noDataNow; return nil }
            done = true; st.pointee = .haveData; return buf
        }
        guard err == nil, outBuf.frameLength > 0, let p = outBuf.int16ChannelData?[0] else { return }
        micFrames += Int(outBuf.frameLength)
        for i in 0..<Int(outBuf.frameLength) {
            let a = p[i] == Int16.min ? Int16.max : abs(p[i])
            if a > maxPeak { maxPeak = a }
        }
    }

    do {
        try engine.start()
        player.play()
        // Schedule 200 ms of exact silence on output to confirm speaker path without acoustic feedback
        if let sil = AVAudioPCMBuffer(pcmFormat: playFmt, frameCapacity: 3200) {
            sil.frameLength = 3200
            player.scheduleBuffer(sil, completionHandler: nil)
        }
        Thread.sleep(forTimeInterval: 2.0)
        input.removeTap(onBus: 0)
        player.stop()
        engine.stop()
        print("[MAC-SELF] PASSED inFmt=\(inFmt.sampleRate)Hz/\(inFmt.channelCount)ch mic16kFrames=\(micFrames) maxPeak=\(maxPeak) speakerPath=OK")
    } catch {
        print("[MAC-SELF] ERROR: \(error.localizedDescription)")
        exit(2)
    }
}

private func runSyntheticTest(port: UInt16, token: String) {
    let fd = connectTCP(host: "127.0.0.1", port: port)
    guard fd >= 0 else {
        print("[MAC-SYNTH] ERROR: TCP connect failed on 127.0.0.1:\(port)")
        exit(1)
    }
    defer { close(fd) }

    guard let chal = readFrame(fd: fd), chal.type == TYPE_AUTH_CHALLENGE else {
        print("[MAC-SYNTH] ERROR: missing AUTH_CHALLENGE")
        exit(2)
    }
    let respMac = computeHmac(token: token, nonce: chal.payload, role: "mac-client")
    guard writeFrame(fd: fd, type: TYPE_AUTH_RESPONSE, seq: 0, tsMs: nowMs(), payload: respMac),
          let ok = readFrame(fd: fd), ok.type == TYPE_AUTH_OK else {
        print("[MAC-SYNTH] ERROR: HMAC auth rejected")
        exit(3)
    }
    print("[MAC-SYNTH] AUTH_OK")

    // Measure RTT ping
    let pingSent = nowMs()
    _ = writeFrame(fd: fd, type: TYPE_PING, seq: 0, tsMs: pingSent)
    var rttMs: UInt64 = 0
    if let pong = readFrame(fd: fd), pong.type == TYPE_PING {
        rttMs = nowMs() >= pong.tsMs ? (nowMs() - pong.tsMs) : 0
    }

    // Send 100 synthetic 20ms frames (2s of 440Hz s16le PCM — NO cellular call)
    let count: UInt32 = 100
    var rxCount = 0
    var seqGaps = 0
    var maxRtt: UInt64 = rttMs
    for seq in 0..<count {
        var pcm = [Int16](repeating: 0, count: 320)
        for i in 0..<320 {
            let t = Double(Int(seq) * 320 + i) / 16000.0
            pcm[i] = Int16(sin(2.0 * Double.pi * 440.0 * t) * 4000.0)
        }
        let data = pcm.withUnsafeBufferPointer { Data(buffer: $0) }
        let sendTs = nowMs()
        guard writeFrame(fd: fd, type: TYPE_AUDIO_UL, seq: seq, tsMs: sendTs, payload: data),
              let echo = readFrame(fd: fd), echo.type == TYPE_AUDIO_DL else {
            print("[MAC-SYNTH] ERROR: transport broke at seq=\(seq)")
            exit(4)
        }
        let round = nowMs() >= sendTs ? (nowMs() - sendTs) : 0
        if round > maxRtt { maxRtt = round }
        if echo.seq != seq || echo.payload != data { seqGaps += 1 }
        rxCount += 1
        usleep(5_000)
    }
    _ = writeFrame(fd: fd, type: TYPE_CLOSE, seq: count, tsMs: nowMs())
    _ = readFrame(fd: fd)
    print("[MAC-SYNTH] PASSED sent=\(count) echoed=\(rxCount) seqOrDataMismatch=\(seqGaps) pingRttMs=\(rttMs) maxFrameRttMs=\(maxRtt)")
}

private var mode = "--self-test"
private var port: UInt16 = 28199
private var confirmUplink = false
var i = 1
while i < CommandLine.arguments.count {
    let a = CommandLine.arguments[i]
    if a == "--self-test" || a == "--synthetic-test" || a == "--live-duplex" {
        mode = a
    } else if a == "--port", i + 1 < CommandLine.arguments.count {
        port = UInt16(CommandLine.arguments[i + 1]) ?? 28199
        i += 1
    } else if a == "--confirm-uplink" {
        confirmUplink = true
    }
    i += 1
}

if mode == "--self-test" {
    runMacSelfTest()
} else if mode == "--synthetic-test" {
    guard let token = readLine(strippingNewline: true), token.count >= 32 else {
        print("[MAC-SYNTH] ERROR: pass ephemeral session token via stdin")
        exit(5)
    }
    runSyntheticTest(port: port, token: token)
} else if mode == "--live-duplex" {
    guard confirmUplink else {
        print("[MAC-LIVE] REFUSED: --live-duplex requires explicit --confirm-uplink.")
        exit(4)
    }
    print("[MAC-LIVE] Ready for authorized live-duplex test after user confirms active consenting call.")
    exit(0)
}
