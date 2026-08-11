import Foundation

struct UserAccount: Identifiable, Hashable {
    let username: String
    let homeDirectory: URL
    let displayName: String?

    var id: String { username }
}
