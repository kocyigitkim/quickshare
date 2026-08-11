import Foundation

/// Persists receiver-side resume state: which relative paths of a session already
/// completed. No database — one small JSON file per session (§48, §94).
enum SessionStore {
    private struct SessionState: Codable {
        var sourceHost: String
        var totalBytes: UInt64
        var completedFiles: [String]
    }

    private static var sessionsDirectory: URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("QuickShare/Sessions")
        try? FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
        return base
    }

    private static func fileURL(for sessionId: UUID) -> URL {
        sessionsDirectory.appendingPathComponent("\(sessionId.uuidString).json")
    }

    static func completedPaths(for sessionId: UUID) -> Set<String> {
        guard let data = try? Data(contentsOf: fileURL(for: sessionId)),
              let state = try? JSONDecoder().decode(SessionState.self, from: data)
        else {
            return []
        }
        return Set(state.completedFiles)
    }

    static func markCompleted(sessionId: UUID, sourceHost: String, totalBytes: UInt64, path: String) {
        var state = (try? Data(contentsOf: fileURL(for: sessionId)))
            .flatMap { try? JSONDecoder().decode(SessionState.self, from: $0) }
            ?? SessionState(sourceHost: sourceHost, totalBytes: totalBytes, completedFiles: [])

        guard !state.completedFiles.contains(path) else { return }
        state.completedFiles.append(path)
        try? JSONEncoder().encode(state).write(to: fileURL(for: sessionId))
    }

    static func clear(sessionId: UUID) {
        try? FileManager.default.removeItem(at: fileURL(for: sessionId))
    }
}
