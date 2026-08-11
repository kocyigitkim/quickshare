import Foundation

enum TransferConstants {
    static let defaultPort: UInt16 = 47100
    /// Dedicated port for silent, PIN-free trusted-peer reconnects (`AutoReconnectService`)
    /// — kept separate from `defaultPort` so it never races with a manual first-time pairing
    /// listening on the same machine.
    static let autoReconnectPort: UInt16 = 47101
    /// Data-channel ports are derived as `controlPort + dataChannelPortOffset ... + dataChannelCount`.
    /// Must stay clear of `autoReconnectPort`, which `AutoReconnectService` holds for the app's
    /// entire lifetime — `defaultPort + 1` collides with it, so the offset starts higher.
    static let dataChannelPortOffset: UInt16 = 10
    static let chunkSize = 4 * 1024 * 1024
    static let protocolVersion: UInt8 = 1

    /// Files at or under this size travel in a batch instead of their own
    /// begin/data/end round trip — collapsing thousands of tiny-file round trips
    /// (node_modules, Xcode DerivedData, Android NDK site-packages, …) into a handful
    /// of frames. Larger files still stream individually via `sendFile`/`receiveFile`.
    static let batchEligibleFileSize: UInt64 = 256 * 1024
    static let batchMaxTotalBytes: UInt64 = 8 * 1024 * 1024
    static let batchMaxFileCount = 256

    /// Every batch-ineligible file (i.e. bigger than `batchEligibleFileSize`) is split
    /// into this many parts and streamed across that many dedicated TCP connections at
    /// once — the control connection carries only metadata (hello, manifest, resume
    /// info, directory/symlink/file-begin/file-end signaling), never file bytes.
    static let dataChannelCount = 4

    /// `controlPort + dataChannelPortOffset + index`, overflow-checked — a user-entered
    /// control port close to `UInt16.max` would otherwise trap the process instead of
    /// surfacing a normal connection error.
    static func dataChannelPort(controlPort: UInt16, index: Int) -> UInt16? {
        let (sum1, overflow1) = controlPort.addingReportingOverflow(dataChannelPortOffset)
        guard !overflow1 else { return nil }
        let (sum2, overflow2) = sum1.addingReportingOverflow(UInt16(index))
        guard !overflow2 else { return nil }
        return sum2
    }
}
