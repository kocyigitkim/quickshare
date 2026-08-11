import Foundation

/// A previously-paired Mac. Once created, reconnecting never asks for the PIN again —
/// `token` (rotated on every successful connection) is presented instead.
struct TrustedPeer: Codable, Identifiable, Equatable {
    let id: UUID
    var name: String
    var host: String
    var port: UInt16
    var token: String
    var createdAt: Date
    var lastConnectedAt: Date?
}
