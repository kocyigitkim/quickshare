import Foundation

/// Packs/unpacks `.app` bundles with `/usr/bin/tar` (macOS's bsdtar) instead of walking
/// them file-by-file over the wire. tar natively preserves permissions, symlinks, and
/// extended attributes in one atomic archive — the exact set of things a bundle's code
/// signature depends on — so a bundle either arrives byte-for-byte intact or the whole
/// archive fails; there's no way for it to land "half-transferred but still runnable
/// enough to double-click," which is what made per-file transfers occasionally produce
/// apps that looked copied but wouldn't launch.
enum AppBundleArchiver {
    static func createTar(for appPath: URL) throws -> URL {
        let tempDir = FileManager.default.temporaryDirectory.appendingPathComponent("QuickShareArchives", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        let tarURL = tempDir.appendingPathComponent("\(UUID().uuidString).tar")

        try run(
            "/usr/bin/tar",
            ["-cf", tarURL.path, "-C", appPath.deletingLastPathComponent().path, appPath.lastPathComponent]
        )
        return tarURL
    }

    /// Extracts into `destinationParent` and returns the single `.app` bundle produced.
    static func extractTar(at tarURL: URL, into destinationParent: URL) throws -> URL {
        try FileManager.default.createDirectory(at: destinationParent, withIntermediateDirectories: true)
        try run("/usr/bin/tar", ["-xf", tarURL.path, "-C", destinationParent.path])

        let contents = try FileManager.default.contentsOfDirectory(at: destinationParent, includingPropertiesForKeys: nil)
        guard let appURL = contents.first(where: { $0.pathExtension == "app" }) else {
            throw MigrationError.cannotWriteFile
        }
        return appURL
    }

    private static func run(_ executable: String, _ arguments: [String]) throws {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: executable)
        process.arguments = arguments
        let stderrPipe = Pipe()
        process.standardError = stderrPipe

        try process.run()
        process.waitUntilExit()

        guard process.terminationStatus == 0 else {
            let message = String(data: stderrPipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
            throw NSError(domain: "QuickShare.tar", code: Int(process.terminationStatus), userInfo: [NSLocalizedDescriptionKey: message])
        }
    }
}
