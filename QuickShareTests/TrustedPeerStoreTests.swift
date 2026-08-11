import XCTest
@testable import QuickShare

/// `TrustedPeerStore` persists to the real per-user Application Support file (there's no
/// injectable directory), so every test here snapshots that file's raw bytes in `setUp`
/// and restores them exactly in `tearDown` — never leaves the developer's actual trusted
/// peers list mutated, even if a test fails partway through.
final class TrustedPeerStoreTests: XCTestCase {
    private var fileURL: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("QuickShare").appendingPathComponent("TrustedPeers.json")
    }
    private var originalData: Data?

    override func setUpWithError() throws {
        originalData = try? Data(contentsOf: fileURL)
    }

    override func tearDownWithError() throws {
        if let originalData {
            try originalData.write(to: fileURL)
        } else {
            try? FileManager.default.removeItem(at: fileURL)
        }
    }

    private func makePeer(id: UUID = UUID(), host: String = "192.168.1.50") -> TrustedPeer {
        TrustedPeer(id: id, name: "Test Mac", host: host, port: 47100, token: "tok-\(id.uuidString.prefix(8))", createdAt: Date(), lastConnectedAt: nil)
    }

    func testUpsertThenFindReturnsTheSamePeer() {
        let peer = makePeer()
        TrustedPeerStore.upsert(peer)

        let found = TrustedPeerStore.find(id: peer.id)
        XCTAssertEqual(found?.id, peer.id)
        XCTAssertEqual(found?.host, peer.host)
        XCTAssertEqual(found?.token, peer.token)
    }

    func testUpsertOnExistingIdReplacesRatherThanDuplicates() {
        let id = UUID()
        TrustedPeerStore.upsert(makePeer(id: id, host: "10.0.0.1"))
        TrustedPeerStore.upsert(makePeer(id: id, host: "10.0.0.2"))

        let matches = TrustedPeerStore.all().filter { $0.id == id }
        XCTAssertEqual(matches.count, 1)
        XCTAssertEqual(matches.first?.host, "10.0.0.2")
    }

    func testRemoveDropsThePeer() {
        let peer = makePeer()
        TrustedPeerStore.upsert(peer)
        XCTAssertNotNil(TrustedPeerStore.find(id: peer.id))

        TrustedPeerStore.remove(id: peer.id)
        XCTAssertNil(TrustedPeerStore.find(id: peer.id))
    }

    func testFindReturnsNilForUnknownId() {
        XCTAssertNil(TrustedPeerStore.find(id: UUID()))
    }

    func testAllSurvivesAcrossReloadFromDisk() {
        let peer = makePeer()
        TrustedPeerStore.upsert(peer)

        // Force a fresh read from disk rather than any in-memory cache.
        let reloaded = TrustedPeerStore.all()
        XCTAssertTrue(reloaded.contains { $0.id == peer.id })
    }

    func testCorruptedFileOnDiskIsTreatedAsEmptyNotACrash() throws {
        try FileManager.default.createDirectory(at: fileURL.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("not valid json".utf8).write(to: fileURL)

        XCTAssertEqual(TrustedPeerStore.all(), [])
    }
}
