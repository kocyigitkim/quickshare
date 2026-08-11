import XCTest
@testable import QuickShare

final class TransferConstantsTests: XCTestCase {
    func testDataChannelPortAddsOffsetAndIndex() {
        XCTAssertEqual(
            TransferConstants.dataChannelPort(controlPort: 47100, index: 0),
            47100 + TransferConstants.dataChannelPortOffset
        )
        XCTAssertEqual(
            TransferConstants.dataChannelPort(controlPort: 47100, index: 3),
            47100 + TransferConstants.dataChannelPortOffset + 3
        )
    }

    func testDataChannelPortReturnsNilOnOverflowInsteadOfTrapping() {
        // A user-entered control port near UInt16.max must never crash the process —
        // this is exactly the scenario that used to trap via unchecked `+`.
        XCTAssertNil(TransferConstants.dataChannelPort(controlPort: .max, index: 0))
        XCTAssertNil(TransferConstants.dataChannelPort(controlPort: UInt16.max - 2, index: 3))
    }

    func testDataChannelPortSucceedsAtTheOverflowBoundary() {
        let controlPort = UInt16.max - TransferConstants.dataChannelPortOffset - 3
        XCTAssertNotNil(TransferConstants.dataChannelPort(controlPort: controlPort, index: 3))
        XCTAssertEqual(TransferConstants.dataChannelPort(controlPort: controlPort, index: 3), UInt16.max)
    }

    func testDefaultAndAutoReconnectPortsDoNotCollideWithDataChannelRange() {
        for index in 0..<TransferConstants.dataChannelCount {
            let port = TransferConstants.dataChannelPort(controlPort: TransferConstants.defaultPort, index: index)
            XCTAssertNotEqual(port, TransferConstants.autoReconnectPort)
        }
    }
}
