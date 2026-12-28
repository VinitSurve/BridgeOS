import AVFoundation
import Foundation

// BridgeOS Mac-side live PCM bridge (strictly opt-in, zero disk recording).
// - Captures Mac default microphone -> converts to 16 kHz mono 16-bit LE PCM -> writes to stdout.
// - Reads 16 kHz mono 16-bit LE PCM from stdin -> plays on Mac default speakers/headphones.
// - Diagnostics go to stderr only.

let targetRate: Double = 16000.0
let targetFmt = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: targetRate, channels: 1, interleaved: true)!

let engine = AVAudioEngine()
let inputNode = engine.inputNode
let inputFmt = inputNode.outputFormat(forBus: 0)

guard let converter = AVAudioConverter(from: inputFmt, to: targetFmt) else {
    FileHandle.standardError.write("[MAC-PCM] ERROR: failed to create AVAudioConverter\n".data(using: .utf8)!)
    exit(1)
}

let player = AVAudioPlayerNode()
engine.attach(player)
let playbackFmt = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: targetRate, channels: 1, interleaved: false)!
engine.connect(player, to: engine.mainMixerNode, format: playbackFmt)

// Mic capture -> stdout (16 kHz mono s16le)
let outHandle = FileHandle.standardOutput
let errHandle = FileHandle.standardError
var ulBytes = 0
var lastLog = Date()

inputNode.installTap(onBus: 0, bufferSize: 1024, format: inputFmt) { buffer, _ in
    let capacity = AVAudioFrameCount(Double(buffer.frameLength) * targetRate / inputFmt.sampleRate) + 32
    guard let outBuf = AVAudioPCMBuffer(pcmFormat: targetFmt, frameCapacity: capacity) else { return }
    var done = false
    var convErr: NSError?
    let status = converter.convert(to: outBuf, error: &convErr) { _, outStatus in
        if done {
            outStatus.pointee = .noDataNow
            return nil
        }
        done = true
        outStatus.pointee = .haveData
        return buffer
    }
    guard status != .error, convErr == nil, outBuf.frameLength > 0, let ptr = outBuf.int16ChannelData?[0] else {
        return
    }
    let byteCount = Int(outBuf.frameLength) * 2
    let data = Data(bytes: ptr, count: byteCount)
    outHandle.write(data)
    ulBytes += byteCount
    if Date().timeIntervalSince(lastLog) >= 2.0 {
        let msg = "[MAC-PCM] micBytesSent=\(ulBytes)\n"
        errHandle.write(msg.data(using: .utf8)!)
        lastLog = Date()
    }
}

// Stdin (16 kHz mono s16le) -> Mac speaker/headphones
let playQueue = DispatchQueue(label: "dev.bridgeos.macpcm.rx")
playQueue.async {
    let inHandle = FileHandle.standardInput
    var leftover = Data()
    while true {
        let chunk = inHandle.availableData
        if chunk.isEmpty { break }
        leftover.append(chunk)
        let wholeBytes = leftover.count - (leftover.count % 2)
        guard wholeBytes > 0 else { continue }
        let frames = AVAudioFrameCount(wholeBytes / 2)
        guard let fBuf = AVAudioPCMBuffer(pcmFormat: playbackFmt, frameCapacity: frames),
              let dst = fBuf.floatChannelData?[0] else { continue }
        fBuf.frameLength = frames
        leftover.withUnsafeBytes { raw in
            let samples = raw.bindMemory(to: Int16.self)
            for i in 0..<Int(frames) {
                dst[i] = Float(samples[i]) / 32768.0
            }
        }
        leftover.removeFirst(wholeBytes)
        player.scheduleBuffer(fBuf, completionHandler: nil)
    }
    engine.stop()
    exit(0)
}

do {
    try engine.start()
    player.play()
    errHandle.write("[MAC-PCM] started input=\(inputFmt.sampleRate)Hz/\(inputFmt.channelCount)ch -> 16kHz/1ch/s16le\n".data(using: .utf8)!)
    RunLoop.main.run()
} catch {
    errHandle.write("[MAC-PCM] ERROR: \(error.localizedDescription)\n".data(using: .utf8)!)
    exit(2)
}
