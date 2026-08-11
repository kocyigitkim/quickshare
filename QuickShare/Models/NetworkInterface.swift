import Foundation

enum InterfaceType {
    case wifi
    case ethernet
    case other
}

struct NetworkInterface: Identifiable, Hashable {
    let id: String
    let name: String
    let address: String
    let type: InterfaceType
}
