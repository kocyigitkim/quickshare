import Foundation

/// The `TransferConstants.dataChannelCount` extra TCP connections (control port + 1…N)
/// established alongside a pairing's control channel. Purely a byte pipe — file identity
/// and offset travel inside each `.dataChunk` frame (`DataChunkFraming`), so any channel
/// can carry bytes for any file at any time; callers pick channels by index to match a
/// deterministic `TransferPartitioning` split, not through the pool itself.
@MainActor
final class DataChannelPool {
    let channels: [TransferService]

    init(channels: [TransferService]) {
        self.channels = channels
    }

    func close() {
        channels.forEach { $0.close() }
    }
}
