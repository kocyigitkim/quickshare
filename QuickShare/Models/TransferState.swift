import Foundation

enum AppMode {
    case send
    case receive
}

enum Screen: Hashable {
    case send
    case receive
    case selectData
    case transfer
    case complete
}

enum TransferState: Equatable {
    case idle
    case connecting
    case awaitingConfirmation
    case transferring
    case cancelled
    case failed(String)
    case completed
}
