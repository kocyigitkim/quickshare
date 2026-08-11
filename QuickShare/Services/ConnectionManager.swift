import Foundation

/// Owns every active `PeerConnection` (bidirectional pairing) for the process lifetime.
/// Single source of truth for the tray popup, transfer windows, and the Finder share
/// picker — all three just observe this list instead of holding their own state.
@MainActor
final class ConnectionManager: ObservableObject {
    static let shared = ConnectionManager()

    @Published private(set) var connections: [PeerConnection] = []

    private init() {}

    /// Replaces any existing connection sharing the same stable identity (e.g. a fresh
    /// reconnect for a `TrustedPeer` we already had a — possibly stale — entry for).
    func add(_ connection: PeerConnection) {
        if let existing = connections.first(where: { $0.id == connection.id }) {
            existing.close()
            connections.removeAll { $0.id == connection.id }
        }
        connections.append(connection)
    }

    func remove(_ connection: PeerConnection) {
        connection.close()
        connections.removeAll { $0.id == connection.id }
    }

    /// Drops a transient placeholder (e.g. a "connecting…" entry registered under a
    /// temporary id before the pairing identity is known) without touching its sockets.
    func removeWithoutClosing(_ connection: PeerConnection) {
        connections.removeAll { $0 === connection }
    }

    func connection(for id: PeerConnection.ID) -> PeerConnection? {
        connections.first { $0.id == id }
    }
}
