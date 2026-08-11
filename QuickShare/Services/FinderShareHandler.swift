import AppKit
import SwiftUI

/// Registered as `NSApp.servicesProvider`; receives Finder's "Share via QuickShare"
/// Services-menu invocation with the selected file/folder URLs on the pasteboard.
///
/// NSServices always dispatches on the main thread, but the method itself is plain
/// `@objc` (not `@MainActor`) so it stays callable from AppKit's ObjC-based dispatch
/// without a Swift concurrency thunk getting in the way; work is handed to the main
/// actor explicitly before touching any MainActor-isolated state.
final class FinderShareHandler: NSObject {
    @objc func shareViaQuickShare(
        _ pasteboard: NSPasteboard, userData: String, error: AutoreleasingUnsafeMutablePointer<NSString>
    ) {
        guard let urls = pasteboard.readObjects(forClasses: [NSURL.self], options: nil) as? [URL],
              !urls.isEmpty
        else {
            error.pointee = "QuickShare: Paylaşılacak dosya bulunamadı." as NSString
            return
        }

        Task { @MainActor in
            let (items, overrides) = FinderShareHandler.buildShareItems(from: urls)
            guard !items.isEmpty else { return }
            PendingShareStore.shared.setPending(items: items, sourceOverrides: overrides)
            ShareWindowController.shared.show()
        }
    }

    /// Mirrors `MigrationScanner`'s namespacing: a dropped folder's own name becomes the
    /// path prefix for everything under it, so the receiver reconstructs the same layout.
    static func buildShareItems(from urls: [URL]) -> (items: [MigrationItem], sourceOverrides: [String: URL]) {
        var items: [MigrationItem] = []
        var overrides: [String: URL] = [:]

        for url in urls {
            var isDirectory: ObjCBool = false
            guard FileManager.default.fileExists(atPath: url.path, isDirectory: &isDirectory) else { continue }
            let name = url.lastPathComponent

            if isDirectory.boolValue {
                items.append(MigrationItem(
                    relativePath: name, type: .directory, size: 0,
                    modifiedAt: nil, permissions: 0o755, linkTarget: nil
                ))
                for item in FileScanner.enumerateTree(root: url) {
                    let prefixedPath = "\(name)/\(item.relativePath)"
                    items.append(MigrationItem(
                        relativePath: prefixedPath, type: item.type, size: item.size,
                        modifiedAt: item.modifiedAt, permissions: item.permissions, linkTarget: item.linkTarget
                    ))
                    if item.type == .file {
                        overrides[prefixedPath] = url.appendingPathComponent(item.relativePath)
                    }
                }
            } else {
                let attributes = try? FileManager.default.attributesOfItem(atPath: url.path)
                let size = (attributes?[.size] as? NSNumber)?.uint64Value ?? 0
                let permissions = (attributes?[.posixPermissions] as? NSNumber)?.uint16Value
                items.append(MigrationItem(
                    relativePath: name, type: .file, size: size,
                    modifiedAt: attributes?[.modificationDate] as? Date, permissions: permissions, linkTarget: nil
                ))
                overrides[name] = url
            }
        }

        return (items, overrides)
    }
}

/// Hosts `ShareTargetPickerView` in a plain `NSWindow` rather than a SwiftUI
/// `WindowGroup` scene, since the Services call arrives outside any SwiftUI view
/// context (there's no `openWindow` environment action available from an `NSObject`
/// services provider) and the app may have zero windows open when Finder invokes it.
@MainActor
final class ShareWindowController: NSObject, NSWindowDelegate {
    static let shared = ShareWindowController()

    private var window: NSWindow?

    private override init() {}

    func show() {
        if let window {
            window.makeKeyAndOrderFront(nil)
            NSApp.activate(ignoringOtherApps: true)
            return
        }

        let rootView = ShareTargetPickerView(onFinish: { [weak self] in self?.close() })
            .environmentObject(ConnectionManager.shared)
            .environmentObject(PendingShareStore.shared)

        let hosting = NSHostingController(rootView: rootView)
        let newWindow = NSWindow(contentViewController: hosting)
        newWindow.title = "QuickShare ile Paylaş"
        newWindow.styleMask = [.titled, .closable, .miniaturizable]
        newWindow.setContentSize(NSSize(width: 420, height: 480))
        newWindow.center()
        newWindow.delegate = self
        newWindow.isReleasedWhenClosed = false
        window = newWindow

        newWindow.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func close() {
        window?.close()
    }

    func windowWillClose(_ notification: Notification) {
        PendingShareStore.shared.clear()
        window = nil
    }
}
