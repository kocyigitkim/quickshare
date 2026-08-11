import Foundation

/// Maps a sender's synthetic namespace (`"<Category>/…"`, `"Applications/<Bundle>/…"`,
/// `"AppData/<Bundle>/<Kind>/…"` — see `MigrationScanner`) back to where it actually
/// belongs on the receiving Mac, instead of writing it verbatim under the home
/// directory. Without this, `.app` bundles never reach `/Applications` and application
/// data lands in a meaningless `~/AppData/…` folder the target app never looks at —
/// the app "transfers" but never actually works on the new Mac.
enum DestinationResolver {
    /// Splits `relativePath` into the base directory it belongs under and the remaining
    /// path underneath that base — feed the remainder into `PathSanitizer.resolve`.
    static func resolveRoot(relativePath: String, homeDirectory: URL) -> (root: URL, remainder: String) {
        let components = relativePath.split(separator: "/").map(String.init)
        guard let first = components.first else {
            return (homeDirectory, relativePath)
        }

        if first == "Applications" {
            let rest = components.dropFirst().joined(separator: "/")
            let systemApplications = URL(fileURLWithPath: "/Applications")
            if FileManager.default.isWritableFile(atPath: systemApplications.path) {
                return (systemApplications, rest)
            }
            return (homeDirectory.appendingPathComponent("Applications"), rest)
        }

        if first == "AppData", components.count >= 3 {
            let bundleFolder = components[1]
            let kind = components[2]
            let rest = components.dropFirst(3).joined(separator: "/")
            let library = homeDirectory.appendingPathComponent("Library")
            switch kind {
            case "Application Support":
                return (library.appendingPathComponent("Application Support").appendingPathComponent(bundleFolder), rest)
            case "Preferences":
                return (library.appendingPathComponent("Preferences"), rest)
            case "Containers":
                return (library.appendingPathComponent("Containers").appendingPathComponent(bundleFolder), rest)
            default:
                return (library.appendingPathComponent(kind).appendingPathComponent(bundleFolder), rest)
            }
        }

        return (homeDirectory, relativePath)
    }
}
