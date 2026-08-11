import Foundation

enum MessageType: UInt8 {
    case hello = 0x01
    case manifest = 0x02

    case directory = 0x10
    case fileBegin = 0x11
    case fileData = 0x12
    case fileEnd = 0x13
    case symlink = 0x14
    /// Metadata header for a batch of small files (§106 small-file problem): one round
    /// trip's worth of JSON, immediately followed by one `fileData` frame holding every
    /// file's bytes concatenated in order — instead of a begin/data/end round trip each.
    case fileBatch = 0x15
    /// Carried only on the 4 parallel data connections (never the control connection):
    /// a `DataChunkFraming`-encoded {path, offset, bytes} triple.
    case dataChunk = 0x16

    case acknowledge = 0x20
    case skip = 0x21

    case complete = 0x30
    case cancel = 0x31

    case error = 0xFF
}

enum FrameError: LocalizedError {
    case unknownMessageType(UInt8)
    case connectionClosed
    /// A peer's declared frame length exceeded `Frame.maxPayloadSize`. Rejected before
    /// any byte of the payload is read — the only alternative is casting an
    /// attacker-controlled `UInt64` straight to `Int`, which traps the process outright
    /// once the value exceeds `Int.max`, reachable pre-authentication by anyone who can
    /// open a TCP connection to the listening port (the very first frame read is the
    /// unvalidated `.hello`).
    case payloadTooLarge(UInt64)

    var errorDescription: String? {
        switch self {
        case .unknownMessageType(let byte):
            return "Bilinmeyen mesaj türü (0x\(String(byte, radix: 16)))."
        case .connectionClosed:
            return "Bağlantı karşı taraftan kapatıldı."
        case .payloadTooLarge(let length):
            return "Karşı taraf beklenenden çok büyük bir veri bloğu bildirdi (\(length) bayt)."
        }
    }
}

struct Frame {
    static let headerSize = 9
    /// Generous upper bound for any single frame payload — well above the largest
    /// legitimate one in practice (a `.fileBatch` blob capped at
    /// `TransferConstants.batchMaxTotalBytes`, or a `.manifest` listing tens of
    /// thousands of files) but far below what would let a malformed or hostile peer
    /// force a huge allocation, or worse, a length that overflows `Int` on cast.
    static let maxPayloadSize: UInt64 = 64 * 1024 * 1024

    let type: MessageType
    let payload: Data

    var encoded: Data {
        var header = Data(capacity: Frame.headerSize + payload.count)
        header.append(type.rawValue)
        var length = UInt64(payload.count).bigEndian
        withUnsafeBytes(of: &length) { header.append(contentsOf: $0) }
        header.append(payload)
        return header
    }

    static func decodeHeader(_ data: Data) throws -> (type: MessageType, length: UInt64) {
        precondition(data.count == headerSize)
        let typeByte = data[data.startIndex]
        guard let type = MessageType(rawValue: typeByte) else {
            throw FrameError.unknownMessageType(typeByte)
        }
        let lengthBytes = data.subdata(in: (data.startIndex + 1)..<(data.startIndex + headerSize))
        let length = lengthBytes.withUnsafeBytes { $0.load(as: UInt64.self) }.bigEndian
        guard length <= maxPayloadSize else {
            throw FrameError.payloadTooLarge(length)
        }
        return (type, length)
    }
}
