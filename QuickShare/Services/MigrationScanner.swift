import Foundation

struct MigrationScanResult {
    var items: [MigrationItem] = []
    /// Absolute source path overrides for `.file` items whose real location isn't
    /// simply `user.homeDirectory/relativePath` (i.e. applications and app data).
    var sourceOverrides: [String: URL] = [:]
    /// Temp `.tar` archives created while scanning (see `AppBundleArchiver`) — delete
    /// these once the send finishes, successfully or not.
    var tempFilesToCleanup: [URL] = []
}

struct ScanProgress {
    let label: String
    let itemsFound: Int
}

/// Builds the combined item list for a migration: personal file categories, selected
/// applications, and their supported application data. Relative paths use a namespace
/// prefix ("<Category>/…", "Applications/<Bundle>/…", "AppData/<Bundle>/<Kind>/…") so the
/// receiver can reconstruct everything under one destination home directory.
/// Runs synchronously — callers should dispatch to a background task (this walks disk I/O).
enum MigrationScanner {
    static func scan(
        user: UserAccount,
        categories: Set<MigrationCategory>,
        apps: [InstalledApplication],
        includeAppData: Bool,
        onProgress: (@Sendable (ScanProgress) -> Void)? = nil
    ) -> MigrationScanResult {
        var result = MigrationScanResult()
        var totalFound = 0

        func reportProgress(label: String, delta: Int) {
            totalFound += delta
            onProgress?(ScanProgress(label: label, itemsFound: totalFound))
        }

        for category in categories {
            let categoryRoot = category.path(for: user)
            guard FileManager.default.fileExists(atPath: categoryRoot.path) else { continue }
            appendSubtree(
                root: categoryRoot, namespace: category.rawValue, into: &result,
                onItemFound: { reportProgress(label: category.displayName, delta: 1) }
            )
        }

        for app in apps {
            // Archived as one atomic tar — but NOT here: creating the tar during
            // scanning would stall the manifest on every selected app's archive time
            // before the transfer even starts. Instead this records a placeholder sized
            // from a cheap recursive `du`, pointing `sourceOverrides` at the bundle
            // itself; `TransferService.sendFile` archives it lazily, right when this
            // item's turn in the send loop actually comes.
            let estimatedSize = (try? FileManager.default.allocatedSizeOfDirectory(at: app.path)) ?? 0
            let relativePath = "Applications/\(app.path.lastPathComponent).tar"
            result.items.append(MigrationItem(
                relativePath: relativePath, type: .file, size: UInt64(estimatedSize),
                modifiedAt: Date(), permissions: nil, linkTarget: nil
            ))
            result.sourceOverrides[relativePath] = app.path
            reportProgress(label: app.name, delta: 1)

            if includeAppData {
                for location in ApplicationDataLocator.locations(for: app, home: user.homeDirectory) {
                    let dataNamespace = "AppData/\(app.path.lastPathComponent)/\(location.category)"
                    appendSubtree(
                        root: location.url, namespace: dataNamespace, into: &result,
                        onItemFound: { reportProgress(label: "\(app.name) verileri", delta: 1) }
                    )
                }
            }
        }

        return result
    }

    private static func appendSubtree(
        root: URL, namespace: String, into result: inout MigrationScanResult, onItemFound: @escaping () -> Void
    ) {
        var isDirectory: ObjCBool = false
        guard FileManager.default.fileExists(atPath: root.path, isDirectory: &isDirectory) else { return }

        if !isDirectory.boolValue {
            // Single file (e.g. a Preferences .plist) — the real filename (e.g.
            // "com.foo.bar.plist") must survive in the path, or the receiver has no way
            // to know what to name it once it's remapped back to ~/Library/Preferences.
            let relativePath = "\(namespace)/\(root.lastPathComponent)"
            let attributes = try? FileManager.default.attributesOfItem(atPath: root.path)
            let size = (attributes?[.size] as? NSNumber)?.uint64Value ?? 0
            let permissions = (attributes?[.posixPermissions] as? NSNumber)?.uint16Value
            let item = MigrationItem(
                relativePath: relativePath, type: .file, size: size,
                modifiedAt: attributes?[.modificationDate] as? Date, permissions: permissions, linkTarget: nil
            )
            result.items.append(item)
            result.sourceOverrides[relativePath] = root
            onItemFound()
            return
        }

        result.items.append(MigrationItem(
            relativePath: namespace, type: .directory, size: 0,
            modifiedAt: nil, permissions: 0o755, linkTarget: nil
        ))

        for item in FileScanner.enumerateTree(root: root, onItemFound: onItemFound) {
            let prefixedPath = "\(namespace)/\(item.relativePath)"
            result.items.append(MigrationItem(
                relativePath: prefixedPath, type: item.type, size: item.size,
                modifiedAt: item.modifiedAt, permissions: item.permissions, linkTarget: item.linkTarget
            ))
            if item.type == .file {
                result.sourceOverrides[prefixedPath] = root.appendingPathComponent(item.relativePath)
            }
        }
    }
}
