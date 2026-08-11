import Foundation

struct SenderSessionRecord: Codable, Identifiable {
    let sessionId: UUID
    let sourceUsername: String
    let categories: [String]
    let appPaths: [String]
    let totalBytes: UInt64
    let totalFiles: UInt64

    var id: UUID { sessionId }
}

/// Persists an in-flight migration's selection so the sender can resume it after a
/// disconnect or relaunch (§94-95). Cleared automatically once a migration completes.
enum SenderSessionStore {
    private static var directory: URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("QuickShare/PendingMigrations")
        try? FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
        return base
    }

    private static func fileURL(for sessionId: UUID) -> URL {
        directory.appendingPathComponent("\(sessionId.uuidString).json")
    }

    static func save(_ record: SenderSessionRecord) {
        try? JSONEncoder().encode(record).write(to: fileURL(for: record.sessionId))
    }

    static func clear(sessionId: UUID) {
        try? FileManager.default.removeItem(at: fileURL(for: sessionId))
    }

    static func all() -> [SenderSessionRecord] {
        guard let files = try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil) else {
            return []
        }
        return files.compactMap { url in
            (try? Data(contentsOf: url)).flatMap { try? JSONDecoder().decode(SenderSessionRecord.self, from: $0) }
        }
    }
}
