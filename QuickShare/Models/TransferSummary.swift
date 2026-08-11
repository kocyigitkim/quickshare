import Foundation

struct TransferSummary {
    let transferredBytes: UInt64
    let transferredFiles: UInt64
    let failedFiles: [String]
    let duration: TimeInterval
    let failed: Bool
    let errorMessage: String?
}
