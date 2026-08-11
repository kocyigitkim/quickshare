import Foundation

struct HelloMessage: Codable {
    let protocolVersion: UInt8
    let computerName: String
    let osVersion: String
    let architecture: String
    /// The 6-digit PIN on first pairing, or a previously-issued `TrustedPeer.token` on
    /// every reconnect after that — either way, this is what the listener checks.
    let connectionCode: String
    /// Port the sender is listening on for the peer to dial back, establishing the
    /// reverse-direction socket of a bidirectional `PeerConnection` pairing.
    let listenPort: UInt16
    /// This Mac's stable identity (`LocalIdentity.id`), so the listener can recognize a
    /// returning peer across IP changes and skip the PIN prompt.
    let senderPeerId: UUID
}

/// Reply to a validated `HelloMessage`. Carries the listener's own identity, a fresh
/// token, and the shared `pairingId` both sides now use as this pairing's stable
/// connection identity — so both can auto-reconnect next time without the PIN.
struct AcknowledgeMessage: Codable {
    let listenerPeerId: UUID
    let listenerName: String
    let token: String
    let pairingId: UUID
}

struct AdHocFileListMessage: Codable {
    let items: [MigrationItem]
    let totalBytes: UInt64
}

struct MigrationUser: Codable, Hashable {
    let sourceUsername: String
    let targetUsername: String
}

struct MigrationManifest: Codable {
    let sessionId: UUID
    let sourceHost: String
    let users: [MigrationUser]
    let items: [MigrationItem]
    let totalBytes: UInt64
    let totalFiles: UInt64
}

struct DirectoryMessage: Codable {
    let path: String
    let permissions: UInt16
}

struct FileBeginMessage: Codable {
    let path: String
    let size: UInt64
    let modifiedAt: Date?
    let permissions: UInt16?
}

struct FileBatchEntry: Codable {
    let path: String
    let size: UInt64
    let modifiedAt: Date?
    let permissions: UInt16?
}

struct FileBatchHeader: Codable {
    let entries: [FileBatchEntry]
}

struct SymlinkMessage: Codable {
    let path: String
    let target: String
}

struct ErrorMessage: Codable {
    let message: String
}

struct ResumeInfoMessage: Codable {
    let completedPaths: [String]
}
