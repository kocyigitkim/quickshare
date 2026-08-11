import Foundation

enum MigrationCategory: String, CaseIterable, Identifiable {
    case desktop = "Desktop"
    case documents = "Documents"
    case downloads = "Downloads"
    case pictures = "Pictures"
    case movies = "Movies"
    case music = "Music"

    var id: String { rawValue }

    var displayName: String {
        switch self {
        case .desktop: return "Masaüstü"
        case .documents: return "Belgeler"
        case .downloads: return "İndirilenler"
        case .pictures: return "Resimler"
        case .movies: return "Filmler"
        case .music: return "Müzik"
        }
    }

    var isDefaultSelected: Bool {
        switch self {
        case .desktop, .documents, .downloads, .pictures: return true
        case .movies, .music: return false
        }
    }

    func path(for user: UserAccount) -> URL {
        user.homeDirectory.appendingPathComponent(rawValue)
    }
}
