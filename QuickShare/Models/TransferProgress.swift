import Foundation

struct TransferProgress: Equatable {
    var totalBytes: UInt64 = 0
    var transferredBytes: UInt64 = 0
    var totalFiles: UInt64 = 0
    var transferredFiles: UInt64 = 0
    var failedFiles: [String] = []
    var currentFile: String = ""
    var bytesPerSecond: Double = 0

    var fraction: Double {
        totalBytes == 0 ? 0 : Double(transferredBytes) / Double(totalBytes)
    }

    var etaSeconds: Double? {
        guard bytesPerSecond > 0, transferredBytes < totalBytes else { return nil }
        return Double(totalBytes - transferredBytes) / bytesPerSecond
    }
}
