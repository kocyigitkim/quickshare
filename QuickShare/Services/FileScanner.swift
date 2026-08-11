import Foundation

enum FileScanner {
    static let globalExcludedNames: Set<String> = [".DS_Store", ".Trashes", "Trash", "Caches", "Logs"]

    /// Enumerates `root` recursively, returning items with paths relative to `root`.
    /// Directories always precede their children; symlinks are captured but never followed.
    /// `onItemFound` is invoked after every item (call site should throttle UI updates).
    static func enumerateTree(root: URL, onItemFound: (() -> Void)? = nil) -> [MigrationItem] {
        var items: [MigrationItem] = []

        let resourceKeys: [URLResourceKey] = [
            .isDirectoryKey, .isRegularFileKey, .isSymbolicLinkKey,
            .fileSizeKey, .contentModificationDateKey,
        ]

        guard let enumerator = FileManager.default.enumerator(
            at: root,
            includingPropertiesForKeys: resourceKeys,
            options: [],
            errorHandler: { _, _ in true }
        ) else {
            return items
        }

        for case let url as URL in enumerator {
            if globalExcludedNames.contains(url.lastPathComponent) {
                enumerator.skipDescendants()
                continue
            }

            guard let values = try? url.resourceValues(forKeys: Set(resourceKeys)) else { continue }
            let relativePath = String(url.path.dropFirst(root.path.count + 1))
            let permissions = posixPermissions(for: url)
            onItemFound?()

            if values.isSymbolicLink == true {
                let target = (try? FileManager.default.destinationOfSymbolicLink(atPath: url.path)) ?? ""
                items.append(MigrationItem(
                    relativePath: relativePath, type: .symlink, size: 0,
                    modifiedAt: nil, permissions: permissions, linkTarget: target
                ))
                enumerator.skipDescendants()
            } else if values.isDirectory == true {
                items.append(MigrationItem(
                    relativePath: relativePath, type: .directory, size: 0,
                    modifiedAt: values.contentModificationDate, permissions: permissions, linkTarget: nil
                ))
            } else if values.isRegularFile == true {
                let size = UInt64(values.fileSize ?? 0)
                items.append(MigrationItem(
                    relativePath: relativePath, type: .file, size: size,
                    modifiedAt: values.contentModificationDate, permissions: permissions, linkTarget: nil
                ))
            }
        }

        return items
    }

    private static func posixPermissions(for url: URL) -> UInt16? {
        guard let attributes = try? FileManager.default.attributesOfItem(atPath: url.path) else { return nil }
        return (attributes[.posixPermissions] as? NSNumber)?.uint16Value
    }
}
