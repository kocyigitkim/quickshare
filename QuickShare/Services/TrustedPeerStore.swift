import Foundation

/// Persists paired devices as one small JSON file — no database (§93).
enum TrustedPeerStore {
    private static var fileURL: URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("QuickShare")
        try? FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
        return base.appendingPathComponent("TrustedPeers.json")
    }

    static func all() -> [TrustedPeer] {
        guard let data = try? Data(contentsOf: fileURL) else { return [] }
        return (try? JSONDecoder().decode([TrustedPeer].self, from: data)) ?? []
    }

    static func find(id: UUID) -> TrustedPeer? {
        all().first { $0.id == id }
    }

    static func upsert(_ peer: TrustedPeer) {
        var peers = all()
        if let index = peers.firstIndex(where: { $0.id == peer.id }) {
            peers[index] = peer
        } else {
            peers.append(peer)
        }
        save(peers)
    }

    static func remove(id: UUID) {
        save(all().filter { $0.id != id })
    }

    private static func save(_ peers: [TrustedPeer]) {
        guard let data = try? JSONEncoder().encode(peers) else { return }
        try? data.write(to: fileURL)
    }
}
