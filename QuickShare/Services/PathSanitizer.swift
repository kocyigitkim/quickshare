import Foundation

enum PathSanitizer {
    /// Resolves a sender-supplied relative path against `root`, rejecting traversal outside it.
    ///
    /// Containment is guaranteed by construction (every component is validated and appended
    /// one at a time) rather than by comparing standardized string paths: `root` usually exists
    /// on disk and `resolved` usually doesn't yet, and `URL.standardizedFileURL` only resolves
    /// symlinks/firmlinks (e.g. macOS's `/Users` → `/System/Volumes/Data/Users`, `/tmp` → `/private/tmp`)
    /// for paths that already exist — so the two sides can standardize to different strings and a
    /// prefix check between them fails even for perfectly legitimate paths.
    static func resolve(relativePath: String, root: URL) throws -> URL {
        let normalizedComponents = relativePath
            .split(separator: "/")
            .map(String.init)
            .filter { $0 != "." && !$0.isEmpty }

        guard !normalizedComponents.isEmpty, !normalizedComponents.contains("..") else {
            throw MigrationError.protocolError
        }

        var resolved = root
        for component in normalizedComponents {
            resolved.appendPathComponent(component)
        }

        return resolved
    }
}
