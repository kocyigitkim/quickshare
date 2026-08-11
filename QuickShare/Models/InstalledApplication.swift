import Foundation

struct InstalledApplication: Identifiable, Hashable {
    let name: String
    let bundleIdentifier: String?
    let version: String?
    let path: URL

    var id: String { path.path }
}
