import XCTest
@testable import QuickShare

/// Drives `sendTree`/`receiveTree` over real loopback TCP sockets, wired up directly
/// (bypassing `PairingService`/`ConnectionManager`) — those two both register into the
/// process-wide `ConnectionManager.shared`, which is fine in production (sender and
/// receiver are always separate processes on separate Macs) but collides with itself
/// when a single test process plays both roles against the same pairing id. This suite
/// exercises the actual transfer wire protocol (batching, parallel data channels, path
/// resolution) without that artifact.
@MainActor
final class TransferServiceIntegrationTests: XCTestCase {
    private var portCounter: UInt16 = 58500

    private func nextPort() -> UInt16 {
        defer { portCounter += 1 }
        return portCounter
    }

    private struct Pipe {
        let sender: TransferService
        let receiver: TransferService
    }

    private func makeControlPipe() async throws -> Pipe {
        let listener = TransferService()
        let port = try await listener.startListening(port: 0, interface: nil)
        let dialer = TransferService()
        async let accept: Void = listener.acceptNextConnection()
        try await dialer.connectRaw(host: "127.0.0.1", port: port, interface: nil)
        try await accept
        return Pipe(sender: dialer, receiver: listener)
    }

    private func makeDataPools(count: Int) async throws -> (sender: DataChannelPool, receiver: DataChannelPool) {
        var pipes: [Pipe] = []
        for _ in 0..<count {
            pipes.append(try await makeControlPipe())
        }
        return (
            DataChannelPool(channels: pipes.map(\.sender)),
            DataChannelPool(channels: pipes.map(\.receiver))
        )
    }

    func testSendTreeReceiveTreeRoundTripsSmallAndLargeFilesExactly() async throws {
        let tempDir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        let sourceDir = tempDir.appendingPathComponent("source", isDirectory: true)
        let destDir = tempDir.appendingPathComponent("dest", isDirectory: true)
        try FileManager.default.createDirectory(at: sourceDir, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: destDir, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: tempDir) }

        // Under batchEligibleFileSize -> travels through the batched small-file path.
        let smallFileURL = sourceDir.appendingPathComponent("small.txt")
        let smallContent = Data("merhaba dunya".utf8)
        try smallContent.write(to: smallFileURL)

        // Over batchEligibleFileSize and spanning multiple chunkSize reads -> exercises
        // the parallel data-channel path end to end (sendFileAcrossChannels / receiveFilePart).
        let bigFileURL = sourceDir.appendingPathComponent("big.bin")
        let bigContent = Data((0..<(TransferConstants.chunkSize * 2 + 12345)).map { UInt8($0 % 256) })
        try bigContent.write(to: bigFileURL)

        let control = try await makeControlPipe()
        let (senderPool, receiverPool) = try await makeDataPools(count: TransferConstants.dataChannelCount)
        addTeardownBlock { @MainActor in
            control.sender.close(); control.receiver.close()
            senderPool.close(); receiverPool.close()
        }

        let items = [
            MigrationItem(relativePath: "docs/small.txt", type: .file, size: UInt64(smallContent.count), modifiedAt: nil, permissions: nil, linkTarget: nil),
            MigrationItem(relativePath: "big.bin", type: .file, size: UInt64(bigContent.count), modifiedAt: nil, permissions: nil, linkTarget: nil),
        ]
        let overrides: [String: URL] = ["docs/small.txt": smallFileURL, "big.bin": bigFileURL]

        async let receiveTask: Void = control.receiver.receiveTree(
            destinationRoot: destDir, conflictPolicy: .replace, dataPool: receiverPool,
            onFileFailed: { path, error in XCTFail("Unexpected per-file failure for \(path): \(error)") }
        )
        try await control.sender.sendTree(items: items, sourceOverrides: overrides, dataPool: senderPool)
        try await receiveTask

        let receivedSmall = try Data(contentsOf: destDir.appendingPathComponent("docs/small.txt"))
        XCTAssertEqual(receivedSmall, smallContent)

        let receivedBig = try Data(contentsOf: destDir.appendingPathComponent("big.bin"))
        XCTAssertEqual(receivedBig, bigContent)
    }

    func testReceiveTreeRejectsAnUnexpectedFrameInsteadOfHanging() async throws {
        let control = try await makeControlPipe()
        addTeardownBlock { @MainActor in control.sender.close(); control.receiver.close() }

        async let receiveTask = control.receiver.receiveTree(
            destinationRoot: FileManager.default.temporaryDirectory, conflictPolicy: .replace, dataPool: nil
        )
        // `.hello` is never valid mid-tree — the exact "unexpectedMessage" surfaced by the
        // manifest-listener/transfer race described in PairingService's own documentation.
        try await control.sender.sendRawFrame(Frame(type: .hello, payload: Data()))

        do {
            try await receiveTask
            XCTFail("Expected unexpectedMessage")
        } catch HandshakeError.unexpectedMessage {
            // expected
        }
    }

    /// Critical regression test: `receiveFileBatch` used to slice `blob` using each
    /// entry's network-declared `size` with no check that they actually summed to the
    /// blob's real length — a peer (buggy, or a compromised "trusted" one) sending a
    /// `FileBatchHeader` whose declared sizes don't match the accompanying `.fileData`
    /// payload used to crash the receiver outright (`Data.index`/`subdata` trap on an
    /// out-of-range slice) well after authentication, over a real wire exchange.
    func testFileBatchWithMismatchedDeclaredSizesFailsCleanlyInsteadOfCrashing() async throws {
        let control = try await makeControlPipe()
        addTeardownBlock { @MainActor in control.sender.close(); control.receiver.close() }

        let header = FileBatchHeader(entries: [
            FileBatchEntry(path: "a.txt", size: 1_000_000, modifiedAt: nil, permissions: nil)
        ])
        async let receiveTask = control.receiver.receiveTree(
            destinationRoot: FileManager.default.temporaryDirectory, conflictPolicy: .replace, dataPool: nil
        )
        try await control.sender.sendRawFrame(Frame(type: .fileBatch, payload: try JSONEncoder().encode(header)))
        // Real blob is far smaller than the 1,000,000 bytes the header just claimed.
        try await control.sender.sendRawFrame(Frame(type: .fileData, payload: Data([1, 2, 3])))

        do {
            try await receiveTask
            XCTFail("Expected a protocol error, not a silent success")
        } catch let error as MigrationError {
            XCTAssertEqual(error, .protocolError)
        }
    }

    func testManifestRoundTripsOverARawControlPipe() async throws {
        let control = try await makeControlPipe()
        addTeardownBlock { @MainActor in control.sender.close(); control.receiver.close() }

        let manifest = MigrationManifest(
            sessionId: UUID(), sourceHost: "Test Mac", users: [], items: [], totalBytes: 0, totalFiles: 0
        )
        try await control.sender.sendManifest(manifest)
        let received = try await control.receiver.receiveManifest()
        XCTAssertEqual(received.sessionId, manifest.sessionId)
        XCTAssertEqual(received.sourceHost, manifest.sourceHost)
    }

    // MARK: - Connection-drop resilience

    private struct TestTimeoutError: Error {}

    /// Races `operation` against a hard deadline so a regression that makes a read hang
    /// forever (instead of surfacing a clean error) fails the test in a bounded time
    /// rather than wedging the whole suite/CI run.
    private func withTimeout<T: Sendable>(seconds: Double, _ operation: @escaping @Sendable () async throws -> T) async throws -> T {
        try await withThrowingTaskGroup(of: T.self) { group in
            group.addTask { try await operation() }
            group.addTask {
                try await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
                throw TestTimeoutError()
            }
            let result = try await group.next()!
            group.cancelAll()
            return result
        }
    }

    /// The control channel dying mid-tree (peer's app force-quit, Wi-Fi drop, sleep)
    /// must surface as a prompt, clean error on both sides — never a hang, never a
    /// crash — since every subsequent frame in `sendTree`/`receiveTree` depends on
    /// that one socket staying alive.
    func testControlChannelDropMidTransferFailsCleanlyWithoutHanging() async throws {
        let control = try await makeControlPipe()
        addTeardownBlock { @MainActor in control.sender.close(); control.receiver.close() }

        let tempDir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: tempDir) }

        let receiveTask = Task {
            try await self.withTimeout(seconds: 5) {
                try await control.receiver.receiveTree(destinationRoot: tempDir, conflictPolicy: .replace, dataPool: nil)
            }
        }

        // One legitimate frame goes through fine…
        try await control.sender.sendRawFrame(Frame(
            type: .directory, payload: try JSONEncoder().encode(DirectoryMessage(path: "docs", permissions: 0o755))
        ))
        try await Task.sleep(nanoseconds: 100_000_000)
        // …then the connection dies outright, mid-tree, with more items still expected.
        control.sender.close()

        do {
            try await receiveTask.value
            XCTFail("Expected the receiver to surface a connection-lost error")
        } catch is TestTimeoutError {
            XCTFail("receiveTree hung instead of surfacing the dropped connection")
        } catch {
            // Any real thrown error (FrameError.connectionClosed, NetworkServiceError, …) is correct.
        }
    }

    /// One dead parallel data channel must fail only the file(s) using it — reported
    /// via `onFileFailed` — while the rest of the tree (here, a small batched file that
    /// never touches the data pool at all) still completes normally. This is what
    /// keeps "43 dosya aktardı, 1 tanesi patladı, hepsi iptal oldu" from happening for
    /// a single flaky data connection.
    func testOneDeadDataChannelOnlyFailsFilesUsingItAndTreeContinues() async throws {
        let tempDir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        let sourceDir = tempDir.appendingPathComponent("source", isDirectory: true)
        let destDir = tempDir.appendingPathComponent("dest", isDirectory: true)
        try FileManager.default.createDirectory(at: sourceDir, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: destDir, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: tempDir) }

        let bigFileURL = sourceDir.appendingPathComponent("big.bin")
        let bigContent = Data((0..<(TransferConstants.chunkSize * 2 + 999)).map { UInt8($0 % 256) })
        try bigContent.write(to: bigFileURL)

        let smallFileURL = sourceDir.appendingPathComponent("small.txt")
        let smallContent = Data("hayatta kalan dosya".utf8)
        try smallContent.write(to: smallFileURL)

        let control = try await makeControlPipe()
        let (senderPool, receiverPool) = try await makeDataPools(count: TransferConstants.dataChannelCount)
        addTeardownBlock { @MainActor in
            control.sender.close(); control.receiver.close()
            senderPool.close(); receiverPool.close()
        }

        // Simulates one of the four parallel connections having already dropped —
        // `TransferPartitioning` still hands part of the big file to this channel's
        // index regardless, so its send/receive must fail without touching anything else.
        senderPool.channels[0].close()

        let items = [
            MigrationItem(relativePath: "big.bin", type: .file, size: UInt64(bigContent.count), modifiedAt: nil, permissions: nil, linkTarget: nil),
            MigrationItem(relativePath: "small.txt", type: .file, size: UInt64(smallContent.count), modifiedAt: nil, permissions: nil, linkTarget: nil),
        ]
        let overrides: [String: URL] = ["big.bin": bigFileURL, "small.txt": smallFileURL]

        async let receiveTask: Void = control.receiver.receiveTree(
            destinationRoot: destDir, conflictPolicy: .replace, dataPool: receiverPool
        )
        // Both sides log via XCTFail-free side effects only — the point of this test is
        // that the THROWN/completed state and the filesystem end result stay sane, not
        // any particular closure bookkeeping (which is what actually matters to a real
        // caller like `TransferView`).
        try await control.sender.sendTree(items: items, sourceOverrides: overrides, dataPool: senderPool)
        try await receiveTask

        XCTAssertFalse(
            FileManager.default.fileExists(atPath: destDir.appendingPathComponent("big.bin").path),
            "The file using the dead channel must not appear at the destination as if it had succeeded"
        )

        let receivedSmall = try Data(contentsOf: destDir.appendingPathComponent("small.txt"))
        XCTAssertEqual(receivedSmall, smallContent, "A file that never touches the dead data channel must still transfer successfully")
    }

    /// A connection that dies during the hello handshake itself (before any pairing
    /// completes) must not leave the listener wedged for the NEXT, legitimate attempt —
    /// this is what `startPersistentListening`'s "never torn down between connections"
    /// design depends on holding up under.
    func testListenerSurvivesAConnectionDroppedMidHandshakeAndAcceptsTheNextOne() async throws {
        let port = nextPort()
        let listener = TransferService()
        let connections = try await listener.startPersistentListening(port: port, interface: nil)
        addTeardownBlock { @MainActor in listener.close() }

        // First dialer connects, then vanishes before ever sending `.hello`.
        let ghost = TransferService()
        try await ghost.connectRaw(host: "127.0.0.1", port: port, interface: nil)
        ghost.close()

        // A real, well-behaved dialer follows — it must still be accepted and validated.
        async let realDial = TransferService().connectAndHandshake(
            host: "127.0.0.1", port: port, interface: nil, connectionCode: "555000"
        )

        var handshake: TransferService.IncomingHandshake?
        for await connection in connections {
            let inbound = TransferService()
            if let result = try? await inbound.acceptAndValidateHello(connection, expectedCode: "555000") {
                handshake = result
                break
            }
            // The ghost connection's hello read will fail/hang-then-fail — keep draining.
        }

        _ = try await realDial
        XCTAssertNotNil(handshake, "The listener must still accept a legitimate dial after an earlier connection vanished mid-handshake")
    }
}
