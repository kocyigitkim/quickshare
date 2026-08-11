import Foundation

/// Splits a file into up to N contiguous byte ranges, one per parallel data channel —
/// deterministic given only `totalSize`/`channelCount`, so sender and receiver always
/// agree on the split without negotiating it over the wire.
enum TransferPartitioning {
    struct Part: Equatable {
        let offset: UInt64
        let length: UInt64
    }

    static func parts(totalSize: UInt64, channelCount: Int) -> [Part] {
        guard totalSize > 0, channelCount > 0 else { return [] }
        let base = totalSize / UInt64(channelCount)
        let remainder = totalSize % UInt64(channelCount)

        var parts: [Part] = []
        var offset: UInt64 = 0
        for i in 0..<channelCount {
            let length = base + (UInt64(i) < remainder ? 1 : 0)
            guard length > 0 else { continue }
            parts.append(Part(offset: offset, length: length))
            offset += length
        }
        return parts
    }
}
