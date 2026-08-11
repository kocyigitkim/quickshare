import Foundation

/// Computes each app bundle's on-disk size off the main actor and caches the result,
/// so SwiftUI never re-triggers a recursive directory walk on every redraw.
@MainActor
final class AppSizeCache: ObservableObject {
    @Published private(set) var sizes: [String: Int64] = [:]
    private var inFlight: Set<String> = []

    func size(for app: InstalledApplication) -> Int64? {
        if let cached = sizes[app.id] { return cached }
        guard !inFlight.contains(app.id) else { return nil }
        inFlight.insert(app.id)

        Task.detached(priority: .utility) { [weak self] in
            let size = (try? FileManager.default.allocatedSizeOfDirectory(at: app.path)) ?? 0
            await MainActor.run {
                self?.sizes[app.id] = size
                self?.inFlight.remove(app.id)
            }
        }
        return nil
    }
}
