import Foundation

enum ItemType: String, Codable {
    case file
    case directory
    case symlink
}

struct MigrationItem: Codable, Hashable {
    let relativePath: String
    let type: ItemType
    let size: UInt64
    let modifiedAt: Date?
    let permissions: UInt16?
    let linkTarget: String?
}
