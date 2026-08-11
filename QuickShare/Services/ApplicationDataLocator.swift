import Foundation

/// Resolves the deterministic, bundle-ID-based data locations supported in the MVP
/// (Application Support, Preferences, Containers). Group Containers are intentionally excluded.
enum ApplicationDataLocator {
    struct Location {
        let category: String
        let url: URL
    }

    static func locations(for app: InstalledApplication, home: URL) -> [Location] {
        var results: [Location] = []
        let library = home.appendingPathComponent("Library")

        if let bundleId = app.bundleIdentifier {
            let support = library.appendingPathComponent("Application Support/\(bundleId)")
            if FileManager.default.fileExists(atPath: support.path) {
                results.append(Location(category: "Application Support", url: support))
            }

            let prefs = library.appendingPathComponent("Preferences/\(bundleId).plist")
            if FileManager.default.fileExists(atPath: prefs.path) {
                results.append(Location(category: "Preferences", url: prefs))
            }

            let container = library.appendingPathComponent("Containers/\(bundleId)")
            if FileManager.default.fileExists(atPath: container.path) {
                results.append(Location(category: "Containers", url: container))
            }
        }

        let supportByName = library.appendingPathComponent("Application Support/\(app.name)")
        if !results.contains(where: { $0.category == "Application Support" }),
           FileManager.default.fileExists(atPath: supportByName.path) {
            results.append(Location(category: "Application Support", url: supportByName))
        }

        return results
    }
}
