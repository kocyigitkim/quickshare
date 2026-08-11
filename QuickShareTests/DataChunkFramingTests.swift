import XCTest
@testable import QuickShare

final class DataChunkFramingTests: XCTestCase {
    func testRoundTripsPathOffsetAndData() throws {
        let data = Data((0..<1000).map { UInt8($0 % 256) })
        let encoded = DataChunkFraming.encode(path: "Applications/Foo.app/bytes", offset: 4_294_967_296, data: data)

        let (path, offset, decoded) = try DataChunkFraming.decode(encoded)

        XCTAssertEqual(path, "Applications/Foo.app/bytes")
        XCTAssertEqual(offset, 4_294_967_296)
        XCTAssertEqual(decoded, data)
    }

    func testRoundTripsEmptyData() throws {
        let encoded = DataChunkFraming.encode(path: "a", offset: 0, data: Data())
        let (path, offset, decoded) = try DataChunkFraming.decode(encoded)
        XCTAssertEqual(path, "a")
        XCTAssertEqual(offset, 0)
        XCTAssertTrue(decoded.isEmpty)
    }

    func testRoundTripsUnicodePath() throws {
        let path = "Kullanıcılar/Masaüstü/dosyam 🎉.txt"
        let encoded = DataChunkFraming.encode(path: path, offset: 42, data: Data([1, 2, 3]))
        let (decodedPath, offset, decoded) = try DataChunkFraming.decode(encoded)
        XCTAssertEqual(decodedPath, path)
        XCTAssertEqual(offset, 42)
        XCTAssertEqual(decoded, Data([1, 2, 3]))
    }

    func testDecodeTruncatedPayloadThrows() {
        var payload = Data()
        payload.append(0)
        XCTAssertThrowsError(try DataChunkFraming.decode(payload))
    }

    func testDecodeMissingOffsetBytesThrows() {
        let pathData = Data("x".utf8)
        var payload = Data()
        var length = UInt16(pathData.count).bigEndian
        withUnsafeBytes(of: &length) { payload.append(contentsOf: $0) }
        payload.append(pathData)
        // No offset bytes appended — should be rejected, not read out of bounds.
        XCTAssertThrowsError(try DataChunkFraming.decode(payload))
    }
}
