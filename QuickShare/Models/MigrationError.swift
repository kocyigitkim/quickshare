import Foundation

/// Wraps a single-file failure (unreadable source, disk full, can't replace an existing
/// destination file, size mismatch, …) that must NOT abort the rest of the migration —
/// per §80: one bad file gets skipped and recorded, everything else keeps going. Anything
/// NOT wrapped in this (network/connection/protocol-framing errors) is fatal and does
/// stop the whole transfer, since the stream itself can no longer be trusted.
struct RecoverableFileError: Error {
    let underlying: Error
}

enum MigrationError: LocalizedError, Equatable {
    case connectionFailed
    case connectionLost
    case permissionDenied
    case diskFull
    case cannotReadFile
    case cannotWriteFile
    case protocolError
    case cancelled

    var errorDescription: String? {
        switch self {
        case .connectionFailed: return "Bağlantı kurulamadı."
        case .connectionLost: return "Bağlantı koptu."
        case .permissionDenied: return "İzin reddedildi."
        case .diskFull: return "Disk alanı yetersiz."
        case .cannotReadFile: return "Dosya okunamadı."
        case .cannotWriteFile: return "Dosya yazılamadı."
        case .protocolError: return "Protokol hatası."
        case .cancelled: return "Aktarım iptal edildi."
        }
    }
}
