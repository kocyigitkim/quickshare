import Foundation

/// Limits UI-facing progress callbacks to a fixed rate so the hot transfer loop never blocks on SwiftUI.
final class ProgressThrottler: @unchecked Sendable {
    private let interval: TimeInterval
    private var lastFire: Date = .distantPast
    private let lock = NSLock()

    init(updatesPerSecond: Double = 4) {
        self.interval = 1.0 / updatesPerSecond
    }

    func shouldFire(now: Date = Date()) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        guard now.timeIntervalSince(lastFire) >= interval else { return false }
        lastFire = now
        return true
    }
}
