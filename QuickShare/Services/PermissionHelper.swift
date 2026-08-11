import AppKit
import Foundation

enum PermissionHelper {
    static func openFullDiskAccessSettings() {
        guard let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles") else { return }
        NSWorkspace.shared.open(url)
    }

    /// True if any of the given directories exist but can't be listed — a strong signal
    /// Full Disk Access is required (§31-32, §98).
    static func hasInaccessiblePaths(_ urls: [URL]) -> Bool {
        urls.contains { url in
            guard FileManager.default.fileExists(atPath: url.path) else { return false }
            return (try? FileManager.default.contentsOfDirectory(atPath: url.path)) == nil
        }
    }
}
