import Foundation

/// Compact binary (not JSON) framing for `.dataChunk` payloads — this is the hot path
/// for every parallel-port transfer, so every chunk carries its own address
/// (`path` + absolute `offset`) instead of relying on any cross-channel ordering:
/// `[2 bytes path length][path UTF8][8 bytes big-endian offset][raw bytes]`.
enum DataChunkFraming {
    static func encode(path: String, offset: UInt64, data: Data) -> Data {
        let pathData = Data(path.utf8)
        var payload = Data(capacity: 2 + pathData.count + 8 + data.count)
        var pathLength = UInt16(pathData.count).bigEndian
        withUnsafeBytes(of: &pathLength) { payload.append(contentsOf: $0) }
        payload.append(pathData)
        var offsetBE = offset.bigEndian
        withUnsafeBytes(of: &offsetBE) { payload.append(contentsOf: $0) }
        payload.append(data)
        return payload
    }

    static func decode(_ payload: Data) throws -> (path: String, offset: UInt64, data: Data) {
        var cursor = payload.startIndex
        guard payload.distance(from: cursor, to: payload.endIndex) >= 2 else {
            throw FrameError.connectionClosed
        }
        let pathLength = Int(payload.subdata(in: cursor..<(cursor + 2)).withUnsafeBytes { $0.load(as: UInt16.self) }.bigEndian)
        cursor += 2

        guard payload.distance(from: cursor, to: payload.endIndex) >= pathLength + 8 else {
            throw FrameError.connectionClosed
        }
        guard let path = String(data: payload.subdata(in: cursor..<(cursor + pathLength)), encoding: .utf8) else {
            throw FrameError.connectionClosed
        }
        cursor += pathLength

        let offset = payload.subdata(in: cursor..<(cursor + 8)).withUnsafeBytes { $0.load(as: UInt64.self) }.bigEndian
        cursor += 8

        let data = payload.subdata(in: cursor..<payload.endIndex)
        return (path, offset, data)
    }
}
