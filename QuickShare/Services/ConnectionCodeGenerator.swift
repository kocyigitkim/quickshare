import Foundation

enum ConnectionCodeGenerator {
    static func generate() -> String {
        String(format: "%06d", UInt32.random(in: 0...999_999))
    }
}
