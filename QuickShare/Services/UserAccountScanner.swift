import Foundation

enum UserAccountScanner {
    private static let excludedNames: Set<String> = ["Shared", "Guest", ".localized"]

    static func listAccounts() -> [UserAccount] {
        let usersRoot = URL(fileURLWithPath: "/Users")
        guard let entries = try? FileManager.default.contentsOfDirectory(
            at: usersRoot,
            includingPropertiesForKeys: [.isDirectoryKey],
            options: [.skipsHiddenFiles]
        ) else {
            return []
        }

        return entries
            .filter { url in
                let name = url.lastPathComponent
                guard !excludedNames.contains(name) else { return false }
                guard (try? url.resourceValues(forKeys: [.isDirectoryKey]))?.isDirectory == true else { return false }
                return hasValidHomeStructure(at: url)
            }
            .map { UserAccount(username: $0.lastPathComponent, homeDirectory: $0, displayName: nil) }
            .sorted { $0.username < $1.username }
    }

    private static func hasValidHomeStructure(at url: URL) -> Bool {
        let markers = ["Desktop", "Documents", "Library"]
        return markers.contains { FileManager.default.fileExists(atPath: url.appendingPathComponent($0).path) }
    }
}
