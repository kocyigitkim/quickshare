import Foundation

enum AppScanner {
    static func scan() -> [InstalledApplication] {
        let roots = [
            URL(fileURLWithPath: "/Applications"),
            FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Applications"),
        ]

        return roots
            .flatMap { root -> [URL] in
                (try? FileManager.default.contentsOfDirectory(
                    at: root, includingPropertiesForKeys: nil, options: [.skipsHiddenFiles]
                )) ?? []
            }
            .filter { $0.pathExtension == "app" }
            .compactMap(readApp)
            .sorted { $0.name < $1.name }
    }

    private static func readApp(at url: URL) -> InstalledApplication? {
        let infoPlistURL = url.appendingPathComponent("Contents/Info.plist")
        guard let data = try? Data(contentsOf: infoPlistURL),
              let plist = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any]
        else {
            return nil
        }

        let bundleId = plist["CFBundleIdentifier"] as? String
        let name = (plist["CFBundleDisplayName"] as? String)
            ?? (plist["CFBundleName"] as? String)
            ?? url.deletingPathExtension().lastPathComponent
        let version = plist["CFBundleShortVersionString"] as? String

        return InstalledApplication(name: name, bundleIdentifier: bundleId, version: version, path: url)
    }
}
