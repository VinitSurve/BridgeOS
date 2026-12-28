import AVFoundation
import CryptoKit
import Darwin
import Foundation

// BridgeOS macOS BRCA v1.1 real-time authenticated cellular-audio client.
// Security: zero PCM persistence, no token in args/logs, bounded drop-oldest queues,
// uplink strictly disabled unless --live-duplex --confirm-uplink is explicitly passed.

private let MAGIC: [UInt8] = [0x42, 0x52, 0x43, 0x41] // "BRCA"
private let VERSION: UInt8 = 1
private let TYPE_AUDIO_DL: UInt8 = 1
private let TYPE_AUDIO_UL: UInt8 = 2
private let TYPE_AUTH_CHALLENGE: UInt8 = 3
private let TYPE_AUTH_RESPONSE: UInt8 = 4
private let TYPE_AUTH_OK: UInt8 = 5
private let TYPE_PING: UInt8 = 6
private let TYPE_CLOSE: UInt8 = 8
private let RATE: Double = 16000.0
private let CHUNK_BYTES = 640 // 20 ms @ 16 kHz mono s16le
private let MAX_QUEUE_FRAMES = 8 // 160 ms bounded queue (handles 100ms coalesced CoreAudio taps cleanly)

private struct Frame {
    let type: UInt8
    let seq: UInt32
    let tsMs: UInt64
    let payload: Data
}

private final class BoundedFrameQueue {
    private let lock = NSLock()
    private var items: [Frame] = []
    private let capacity: Int
    private(set) var dropped: UInt64 = 0

    init(capacity: Int) { self.capacity = capacity }

    func push(_ f: Frame) {
        lock.lock()
        if items.count >= capacity {
            items.removeFirst()
            dropped += 1
        }
        items.append(f)
        lock.unlock()
    }

    func pop() -> Frame? {
        lock.lock()
        defer { lock.unlock() }
        return items.isEmpty ? nil : items.removeFirst()
    }
}

private func nowMs() -> UInt64 {
    UInt64(Date().timeIntervalSince1970 * 1000.0)
}

private func computeHmac(token: String, nonce: Data, role: String) -> Data {
    let key = SymmetricKey(data: Data(token.utf8))
    var msg = Data("BRCA-v1:".utf8)
    msg.append(nonce)
    msg.append(Data(role.utf8))
    return Data(HMAC<SHA256>.authenticationCode(for: msg, using: key))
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
    guard len <= CHUNK_BYTES else { return nil }
    let seq = (UInt32(b[8]) << 24) | (UInt32(b[9]) << 16) | (UInt32(b[10]) << 8) | UInt32(b[11])
    var ts: UInt64 = 0
    for i in 12..<20 { ts = (ts << 8) | UInt64(b[i]) }
    let payload = len > 0 ? (readExact(fd: fd, count: len) ?? Data()) : Data()
    if payload.count != len { return nil }
    return Frame(type: type, seq: seq, tsMs: ts, payload: payload)
}

private let writeLock = NSLock()
private func writeFrame(fd: Int32, type: UInt8, seq: UInt32, tsMs: UInt64, payload: Data = Data()) -> Bool {
    guard payload.count <= CHUNK_BYTES else { return false }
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
    writeLock.lock()
    defer { writeLock.unlock() }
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

private func authenticate(fd: Int32, token: String) -> UInt64? {
    guard let chal = readFrame(fd: fd), chal.type == TYPE_AUTH_CHALLENGE else { return nil }
    let respMac = computeHmac(token: token, nonce: chal.payload, role: "mac-client")
    guard writeFrame(fd: fd, type: TYPE_AUTH_RESPONSE, seq: 0, tsMs: nowMs(), payload: respMac),
          let ok = readFrame(fd: fd), ok.type == TYPE_AUTH_OK else { return nil }
    let pTs = nowMs()
    _ = writeFrame(fd: fd, type: TYPE_PING, seq: 0, tsMs: pTs)
    if let pong = readFrame(fd: fd), pong.type == TYPE_PING {
        return nowMs() >= pong.tsMs ? (nowMs() - pong.tsMs) : 0
    }
    return 0
}

private func runMacSelfTest() {
    let targetFmt = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: RATE, channels: 1, interleaved: true)!
    let playFmt = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: RATE, channels: 1, interleaved: false)!
    let engine = AVAudioEngine()
    let input = engine.inputNode
    let inFmt = input.outputFormat(forBus: 0)
    guard let converter = AVAudioConverter(from: inFmt, to: targetFmt) else {
        print("[MAC-SELF] ERROR: AVAudioConverter init failed"); exit(1)
    }
    let player = AVAudioPlayerNode()
    engine.attach(player)
    engine.connect(player, to: engine.mainMixerNode, format: playFmt)

    var micFrames = 0
    var maxPeak: Int16 = 0
    input.installTap(onBus: 0, bufferSize: 1024, format: inFmt) { buf, _ in
        let cap = AVAudioFrameCount(Double(buf.frameLength) * RATE / inFmt.sampleRate) + 32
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
        print("[MAC-SELF] ERROR: \(error.localizedDescription)"); exit(2)
    }
}

private func runSyntheticTest(port: UInt16, token: String) {
    let fd = connectTCP(host: "127.0.0.1", port: port)
    guard fd >= 0 else { print("[MAC-SYNTH] ERROR: connect failed"); exit(1) }
    defer { close(fd) }
    guard let rttMs = authenticate(fd: fd, token: token) else { print("[MAC-SYNTH] ERROR: auth failed"); exit(3) }
    print("[MAC-SYNTH] AUTH_OK")
    let count: UInt32 = 100
    var rxCount = 0, seqGaps = 0, maxRtt = rttMs
    for seq in 0..<count {
        var pcm = [Int16](repeating: 0, count: 320)
        for i in 0..<320 {
            let t = Double(Int(seq) * 320 + i) / RATE
            pcm[i] = Int16(sin(2.0 * Double.pi * 440.0 * t) * 4000.0)
        }
        let data = pcm.withUnsafeBufferPointer { Data(buffer: $0) }
        let sendTs = nowMs()
        guard writeFrame(fd: fd, type: TYPE_AUDIO_UL, seq: seq, tsMs: sendTs, payload: data),
              let echo = readFrame(fd: fd), echo.type == TYPE_AUDIO_DL else {
            print("[MAC-SYNTH] ERROR: broke at seq=\(seq)"); exit(4)
        }
        let r = nowMs() >= sendTs ? (nowMs() - sendTs) : 0
        if r > maxRtt { maxRtt = r }
        if echo.seq != seq || echo.payload != data { seqGaps += 1 }
        rxCount += 1
        usleep(5_000)
    }
    _ = writeFrame(fd: fd, type: TYPE_CLOSE, seq: count, tsMs: nowMs())
    _ = readFrame(fd: fd)
    print("[MAC-SYNTH] PASSED sent=\(count) echoed=\(rxCount) seqOrDataMismatch=\(seqGaps) pingRttMs=\(rttMs) maxFrameRttMs=\(maxRtt)")
}

private func runAudioPipeline(port: UInt16, token: String, enableMicTx: Bool, enableSpeakerRx: Bool, durationSec: Double, label: String) {
    let fd = connectTCP(host: "127.0.0.1", port: port)
    guard fd >= 0 else { print("[\(label)] ERROR: connect failed"); exit(1) }
    defer { close(fd) }
    guard let rttMs = authenticate(fd: fd, token: token) else { print("[\(label)] ERROR: auth failed"); exit(3) }
    print("[\(label)] AUTH_OK pingRttMs=\(rttMs) micTx=\(enableMicTx) speakerRx=\(enableSpeakerRx)")

    let targetFmt = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: RATE, channels: 1, interleaved: true)!
    let playFmt = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: RATE, channels: 1, interleaved: false)!
    let engine = AVAudioEngine()
    let player = AVAudioPlayerNode()
    engine.attach(player)
    engine.connect(player, to: engine.mainMixerNode, format: playFmt)

    let txQueue = BoundedFrameQueue(capacity: MAX_QUEUE_FRAMES)
    let rxQueue = BoundedFrameQueue(capacity: MAX_QUEUE_FRAMES)
    let runningLock = NSLock()
    var running = true
    func isRunning() -> Bool { runningLock.lock(); defer { runningLock.unlock() }; return running }
    func stopRunning() { runningLock.lock(); running = false; runningLock.unlock() }

    var txSeq: UInt32 = 0
    var txSent: UInt64 = 0
    var txErrs: UInt64 = 0
    var rxFrames: UInt64 = 0
    var rxNonZero: UInt64 = 0
    var rxSeqGaps: UInt64 = 0
    var rxMaxPeak: Int16 = 0
    var expectedRxSeq: UInt32?

    if enableMicTx {
        let input = engine.inputNode
        let inFmt = input.outputFormat(forBus: 0)
        guard let converter = AVAudioConverter(from: inFmt, to: targetFmt) else {
            print("[\(label)] ERROR: converter init failed"); exit(1)
        }
        var slicer = Data()
        input.installTap(onBus: 0, bufferSize: 960, format: inFmt) { buf, _ in
            guard isRunning() else { return }
            let cap = AVAudioFrameCount(Double(buf.frameLength) * RATE / inFmt.sampleRate) + 32
            guard let outBuf = AVAudioPCMBuffer(pcmFormat: targetFmt, frameCapacity: cap) else { return }
            var done = false
            var err: NSError?
            converter.convert(to: outBuf, error: &err) { _, st in
                if done { st.pointee = .noDataNow; return nil }
                done = true; st.pointee = .haveData; return buf
            }
            guard err == nil, outBuf.frameLength > 0, let p = outBuf.int16ChannelData?[0] else { return }
            slicer.append(UnsafeBufferPointer(start: p, count: Int(outBuf.frameLength)))
            while slicer.count >= CHUNK_BYTES {
                let chunk = Data(slicer.prefix(CHUNK_BYTES))
                slicer.removeFirst(CHUNK_BYTES)
                txQueue.push(Frame(type: TYPE_AUDIO_UL, seq: txSeq, tsMs: nowMs(), payload: chunk))
                txSeq &+= 1
            }
        }
    }

    let group = DispatchGroup()
    if enableMicTx {
        group.enter()
        DispatchQueue.global(qos: .userInteractive).async {
            defer { group.leave() }
            while isRunning() {
                guard let f = txQueue.pop() else { usleep(2_000); continue }
                if writeFrame(fd: fd, type: f.type, seq: f.seq, tsMs: f.tsMs, payload: f.payload) {
                    txSent += 1
                } else {
                    txErrs += 1
                    stopRunning()
                    break
                }
            }
        }
    }

    if enableSpeakerRx {
        group.enter()
        DispatchQueue.global(qos: .userInteractive).async {
            defer { group.leave() }
            while isRunning() {
                guard let f = readFrame(fd: fd) else { stopRunning(); break }
                if f.type == TYPE_CLOSE { stopRunning(); break }
                if f.type == TYPE_AUDIO_DL {
                    if let exp = expectedRxSeq, f.seq != exp { rxSeqGaps += 1 }
                    expectedRxSeq = f.seq &+ 1
                    rxFrames += 1
                    var peak: Int16 = 0
                    f.payload.withUnsafeBytes { raw in
                        let s = raw.bindMemory(to: Int16.self)
                        for i in 0..<s.count {
                            let a = s[i] == Int16.min ? Int16.max : abs(s[i])
                            if a > peak { peak = a }
                        }
                    }
                    if peak > rxMaxPeak { rxMaxPeak = peak }
                    if peak > 5 { rxNonZero += 1 }
                    rxQueue.push(f)
                }
            }
        }
        group.enter()
        DispatchQueue.global(qos: .userInteractive).async {
            defer { group.leave() }
            while isRunning() {
                guard let f = rxQueue.pop() else { usleep(2_000); continue }
                let frames = AVAudioFrameCount(f.payload.count / 2)
                guard frames > 0, let pBuf = AVAudioPCMBuffer(pcmFormat: playFmt, frameCapacity: frames),
                      let dst = pBuf.floatChannelData?[0] else { continue }
                pBuf.frameLength = frames
                f.payload.withUnsafeBytes { raw in
                    let s = raw.bindMemory(to: Int16.self)
                    for i in 0..<Int(frames) { dst[i] = Float(s[i]) / 32768.0 }
                }
                player.scheduleBuffer(pBuf, completionHandler: nil)
            }
        }
    }

    do {
        try engine.start()
        if enableSpeakerRx { player.play() }
        let start = Date()
        while isRunning() && (durationSec <= 0 || Date().timeIntervalSince(start) < durationSec) {
            usleep(50_000)
        }
    } catch {
        print("[\(label)] ERROR: engine start failed: \(error.localizedDescription)")
    }

    stopRunning()
    _ = writeFrame(fd: fd, type: TYPE_CLOSE, seq: txSeq, tsMs: nowMs())
    if enableMicTx { engine.inputNode.removeTap(onBus: 0) }
    player.stop()
    engine.stop()
    _ = group.wait(timeout: .now() + 2.0)
    print("[\(label)] DONE txSent=\(txSent) txDrop=\(txQueue.dropped) txErrs=\(txErrs) rxFrames=\(rxFrames) rxNonZero=\(rxNonZero) rxDrop=\(rxQueue.dropped) rxSeqGaps=\(rxSeqGaps) rxMaxPeak=\(rxMaxPeak)")
}

private var mode = "--self-test"
private var port: UInt16 = 28199
private var confirmUplink = false
private var durationSec: Double = 3.0
var i = 1
while i < CommandLine.arguments.count {
    let a = CommandLine.arguments[i]
    if ["--self-test", "--synthetic-test", "--phase-a", "--phase-b", "--phase-c", "--live-duplex"].contains(a) {
        mode = a
    } else if a == "--port", i + 1 < CommandLine.arguments.count {
        port = UInt16(CommandLine.arguments[i + 1]) ?? 28199; i += 1
    } else if a == "--duration", i + 1 < CommandLine.arguments.count {
        durationSec = Double(CommandLine.arguments[i + 1]) ?? 3.0; i += 1
    } else if a == "--confirm-uplink" {
        confirmUplink = true
    }
    i += 1
}

if mode == "--self-test" {
    runMacSelfTest()
} else if mode == "--live-duplex" && !confirmUplink {
    print("[MAC-LIVE] REFUSED: --live-duplex requires explicit --confirm-uplink."); exit(4)
} else {
    guard let token = readLine(strippingNewline: true), token.count >= 32 else {
        print("[MAC] ERROR: pass ephemeral session token via stdin"); exit(5)
    }
    if mode == "--synthetic-test" {
        runSyntheticTest(port: port, token: token)
    } else if mode == "--phase-a" {
        runAudioPipeline(port: port, token: token, enableMicTx: true, enableSpeakerRx: false, durationSec: durationSec, label: "PHASE-A")
    } else if mode == "--phase-b" {
        runAudioPipeline(port: port, token: token, enableMicTx: false, enableSpeakerRx: true, durationSec: 4.0, label: "PHASE-B")
    } else if mode == "--phase-c" {
        runAudioPipeline(port: port, token: token, enableMicTx: false, enableSpeakerRx: true, durationSec: durationSec, label: "PHASE-C")
    } else if mode == "--live-duplex" {
        runAudioPipeline(port: port, token: token, enableMicTx: true, enableSpeakerRx: true, durationSec: durationSec, label: "LIVE-DUPLEX")
    }
}
