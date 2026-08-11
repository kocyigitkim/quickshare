import XCTest
@testable import QuickShare

final class ConnectionCodeGeneratorTests: XCTestCase {
    func testGeneratesSixDigitCode() {
        for _ in 0..<200 {
            let code = ConnectionCodeGenerator.generate()
            XCTAssertEqual(code.count, 6)
            XCTAssertTrue(code.allSatisfy(\.isNumber), "Code \(code) contains non-digit characters")
        }
    }
}
