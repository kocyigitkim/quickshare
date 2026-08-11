import XCTest
@testable import QuickShare

final class FrameTests: XCTestCase {
    func testEncodedHeaderRoundTrips() throws {
        let frame = Frame(type: .fileData, payload: Data(repeating: 0xAB, count: 5000))
        let encoded = frame.encoded

        let header = encoded.prefix(Frame.headerSize)
        let (type, length) = try Frame.decodeHeader(Data(header))

        XCTAssertEqual(type, .fileData)
        XCTAssertEqual(length, 5000)
        XCTAssertEqual(encoded.count, Frame.headerSize + 5000)
    }

    func testEncodedHeaderForEmptyPayload() throws {
        let frame = Frame(type: .complete, payload: Data())
        let (type, length) = try Frame.decodeHeader(Data(frame.encoded.prefix(Frame.headerSize)))
        XCTAssertEqual(type, .complete)
        XCTAssertEqual(length, 0)
    }

    func testDecodeHeaderRejectsUnknownMessageType() {
        var header = Data([0xEE])
        header.append(Data(repeating: 0, count: 8))
        XCTAssertThrowsError(try Frame.decodeHeader(header)) { error in
            guard case FrameError.unknownMessageType(let byte) = error else {
                return XCTFail("Expected unknownMessageType, got \(error)")
            }
            XCTAssertEqual(byte, 0xEE)
        }
    }

    func testEveryMessageTypeRoundTrips() throws {
        for type: MessageType in [.hello, .manifest, .directory, .fileBegin, .fileData, .fileEnd, .symlink, .fileBatch, .dataChunk, .acknowledge, .skip, .complete, .cancel, .error] {
            let frame = Frame(type: type, payload: Data([1, 2, 3]))
            let (decodedType, length) = try Frame.decodeHeader(Data(frame.encoded.prefix(Frame.headerSize)))
            XCTAssertEqual(decodedType, type)
            XCTAssertEqual(length, 3)
        }
    }

    /// Hand-crafts a 9-byte header claiming an arbitrary length WITHOUT needing that
    /// many actual payload bytes — `decodeHeader` only ever looks at the header.
    private func rawHeader(type: MessageType, length: UInt64) -> Data {
        var header = Data()
        header.append(type.rawValue)
        var lengthBE = length.bigEndian
        withUnsafeBytes(of: &lengthBE) { header.append(contentsOf: $0) }
        return header
    }

    /// Critical regression test: a length whose `UInt64` value exceeds `Int.max` used
    /// to be handed straight to `Int(length)` a few lines downstream in
    /// `NetworkService.receiveFrame` — an unconditional trap, reachable by anyone who
    /// can open a TCP connection to the listening port and send 9 bytes, before any
    /// PIN/token is ever checked (the very first frame read is the unvalidated
    /// `.hello`). `decodeHeader` must reject this outright instead of returning a
    /// length its caller can't safely act on.
    func testDecodeHeaderRejectsLengthThatWouldOverflowIntOnCast() {
        let header = rawHeader(type: .hello, length: UInt64(Int.max) + 1)
        XCTAssertThrowsError(try Frame.decodeHeader(header)) { error in
            guard case FrameError.payloadTooLarge = error else {
                return XCTFail("Expected payloadTooLarge, got \(error)")
            }
        }
    }

    func testDecodeHeaderRejectsLengthAboveMaxPayloadSize() {
        let header = rawHeader(type: .fileData, length: Frame.maxPayloadSize + 1)
        XCTAssertThrowsError(try Frame.decodeHeader(header)) { error in
            guard case FrameError.payloadTooLarge(let length) = error else {
                return XCTFail("Expected payloadTooLarge, got \(error)")
            }
            XCTAssertEqual(length, Frame.maxPayloadSize + 1)
        }
    }

    func testDecodeHeaderAcceptsLengthExactlyAtMaxPayloadSize() throws {
        let header = rawHeader(type: .fileData, length: Frame.maxPayloadSize)
        let (type, length) = try Frame.decodeHeader(header)
        XCTAssertEqual(type, .fileData)
        XCTAssertEqual(length, Frame.maxPayloadSize)
    }
}
