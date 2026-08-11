import Foundation

/// Holds the file/folder selection a Finder "Share via QuickShare" service call just
/// produced, until `ShareTargetPickerView` picks a peer and sends it (or the user cancels).
@MainActor
final class PendingShareStore: ObservableObject {
    static let shared = PendingShareStore()

    @Published private(set) var items: [MigrationItem] = []
    @Published private(set) var sourceOverrides: [String: URL] = [:]

    private init() {}

    var isEmpty: Bool { items.isEmpty }

    var totalBytes: UInt64 {
        items.reduce(0) { $0 + $1.size }
    }

    /// Names of the top-level selection (what the user actually picked in Finder),
    /// not every nested item produced by recursing into folders.
    var topLevelNames: [String] {
        items.filter { !$0.relativePath.contains("/") }.map(\.relativePath)
    }

    func setPending(items: [MigrationItem], sourceOverrides: [String: URL]) {
        self.items = items
        self.sourceOverrides = sourceOverrides
    }

    func clear() {
        items = []
        sourceOverrides = [:]
    }
}
