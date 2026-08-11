import Foundation

enum ConflictPolicy: String, CaseIterable, Identifiable {
    case replace
    case skip

    var id: String { rawValue }

    var displayName: String {
        switch self {
        case .replace: return "Mevcut dosyaların üzerine yaz"
        case .skip: return "Mevcut dosyaları atla"
        }
    }
}
