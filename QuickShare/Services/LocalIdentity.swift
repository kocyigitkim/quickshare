import Foundation

/// This Mac's own stable identity, presented to peers during pairing/reconnect so they
/// can recognize it across sessions regardless of IP changes.
enum LocalIdentity {
    private static let defaultsKey = "com.muhammet.quickshare.localPeerId"

    static var id: UUID {
        if let stored = UserDefaults.standard.string(forKey: defaultsKey), let uuid = UUID(uuidString: stored) {
            return uuid
        }
        let fresh = UUID()
        UserDefaults.standard.set(fresh.uuidString, forKey: defaultsKey)
        return fresh
    }
}
