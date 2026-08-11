import XCTest
@testable import QuickShare

final class TransferPartitioningTests: XCTestCase {
    func testZeroSizeProducesNoParts() {
        XCTAssertEqual(TransferPartitioning.parts(totalSize: 0, channelCount: 4), [])
    }

    func testZeroChannelsProducesNoParts() {
        XCTAssertEqual(TransferPartitioning.parts(totalSize: 100, channelCount: 0).count, 0)
    }

    func testEvenSplitAcrossChannels() {
        let parts = TransferPartitioning.parts(totalSize: 400, channelCount: 4)
        XCTAssertEqual(parts.count, 4)
        parts.forEach { XCTAssertEqual($0.length, 100) }
        XCTAssertEqual(parts.map(\.offset), [0, 100, 200, 300])
    }

    func testRemainderDistributedToFirstParts() {
        let parts = TransferPartitioning.parts(totalSize: 10, channelCount: 4)
        // 10 / 4 = base 2, remainder 2 -> first two channels get an extra byte.
        XCTAssertEqual(parts.map(\.length), [3, 3, 2, 2])
        XCTAssertEqual(parts.map(\.offset), [0, 3, 6, 8])
    }

    func testFewerBytesThanChannelsSkipsEmptyParts() {
        let parts = TransferPartitioning.parts(totalSize: 2, channelCount: 4)
        XCTAssertEqual(parts.count, 2)
        XCTAssertEqual(parts.map(\.length), [1, 1])
    }

    func testPartsCoverTheWholeRangeContiguously() {
        for size: UInt64 in [1, 7, 4096, 10_000_003] {
            let parts = TransferPartitioning.parts(totalSize: size, channelCount: 4)
            let totalCovered = parts.reduce(UInt64(0)) { $0 + $1.length }
            XCTAssertEqual(totalCovered, size)
            var expectedOffset: UInt64 = 0
            for part in parts {
                XCTAssertEqual(part.offset, expectedOffset)
                expectedOffset += part.length
            }
        }
    }
}
