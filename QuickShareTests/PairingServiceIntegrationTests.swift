import XCTest
@testable import QuickShare

/// End-to-end tests over real loopback TCP sockets — these exercise the actual bug
/// fixes (listener cleanup, `knownPeerId` dedup, data-channel pool, TCP keepalive
/// params) rather than mocks, since the reported symptoms ("tray connects but Send
/// can't use it", "aktarım hatası") only ever showed up through the real socket path.
@MainActor
final class PairingServiceIntegrationTests: XCTestCase {
    private var portCounter: UInt16 = 58300

    /// Every test gets its own port range so parallel/back-to-back runs never race a
    /// leftover listener from a previous test onto the same port.
    private func nextPort() -> UInt16 {
        defer { portCounter += 20 }
        return portCounter
    }

    private func trackForCleanup(_ connections: PeerConnection...) {
        addTeardownBlock { @MainActor in
            connections.forEach { ConnectionManager.shared.remove($0) }
        }
    }

    func testConnectAndAwaitIncomingCompleteTheFullHandshake() async throws {
        let port = nextPort()
        let code = "482913"

        async let receiverTask = PairingService.awaitIncoming(port: port, interface: nil, expectedCode: code)
        try await Task.sleep(nanoseconds: 250_000_000) // let the listener reach .ready

        let sender = try await PairingService.connect(
            host: "127.0.0.1", port: port, interface: nil, connectionCode: code
        )
        let receiver = try await receiverTask
        trackForCleanup(sender, receiver)

        XCTAssertEqual(sender.id, receiver.id, "Both sides of a pairing must agree on the same stable identity")
        XCTAssertNotNil(sender.dataPool, "connect() must establish the 4-channel data pool")
        XCTAssertNotNil(receiver.dataPool, "awaitIncoming() must establish the 4-channel data pool")
        XCTAssertEqual(sender.dataPool?.channels.count, TransferConstants.dataChannelCount)

        // The handshake must also have persisted trust, or every future send falls
        // back to asking for the PIN again — the exact "her seferinde host/port/kod
        // girmek zorunda kalıyorum" complaint this fix addresses.
        let trusted = TrustedPeerStore.find(id: sender.id)
        XCTAssertNotNil(trusted)
        addTeardownBlock { TrustedPeerStore.remove(id: sender.id) }
    }

    func testKnownPeerIdReusesAnAlreadyLiveConnectionInsteadOfDialingAgain() async throws {
        let port = nextPort()
        let code = "111222"

        async let receiverTask = PairingService.awaitIncoming(port: port, interface: nil, expectedCode: code)
        try await Task.sleep(nanoseconds: 250_000_000)
        let sender = try await PairingService.connect(host: "127.0.0.1", port: port, interface: nil, connectionCode: code)
        let receiver = try await receiverTask
        trackForCleanup(sender, receiver)
        addTeardownBlock { TrustedPeerStore.remove(id: sender.id) }

        sender.state = .idle // simulate the connection having settled, as SendView leaves it

        // This is the exact scenario behind "tray zaten bağlıyken SendView yeniden
        // bağlanmaya çalışıyor": a caller that already knows the peer's stable id must
        // get the SAME PeerConnection back, not open a second socket set.
        let reused = try await PairingService.connect(
            host: "127.0.0.1", port: port, interface: nil, connectionCode: "irrelevant-wrong-code",
            knownPeerId: sender.id
        )

        XCTAssertTrue(reused === sender, "Expected the existing live connection to be reused, not a new one")
    }

    /// Regression test for the collision `ConnectionManager.add()` guards against: if a
    /// second pairing attempt for the same `knownPeerId` ever raced far enough to reach
    /// `add()` with a live entry already registered, the old entry must be closed and
    /// replaced cleanly rather than leaving two entries pointing at overlapping sockets.
    func testAddReplacesAndClosesAnyExistingEntryWithTheSameId() async throws {
        let port = nextPort()
        let code = "555666"
        async let receiverTask = PairingService.awaitIncoming(port: port, interface: nil, expectedCode: code)
        try await Task.sleep(nanoseconds: 250_000_000)
        let sender = try await PairingService.connect(host: "127.0.0.1", port: port, interface: nil, connectionCode: code)
        _ = try await receiverTask
        addTeardownBlock { TrustedPeerStore.remove(id: sender.id) }

        let replacement = PeerConnection(id: sender.id, peerName: "replacement", peerHost: "0.0.0.0", outbound: TransferService(), inbound: TransferService())
        ConnectionManager.shared.add(replacement)

        XCTAssertEqual(sender.state, .closed, "add() must close out the prior entry sharing the new one's id")
        XCTAssertTrue(ConnectionManager.shared.connection(for: sender.id) === replacement, "The new entry must be what add() leaves registered")

        trackForCleanup(replacement)
    }

    /// Regression test for the actual root cause behind "her seferinde bağlantı kodu
    /// soruyor": `awaitIncomingHello` used to look up trust via
    /// `TrustedPeerStore.find(id: hello.senderPeerId)`, but entries are stored keyed by
    /// the shared *pairing* id, not by either side's `LocalIdentity.id` — so that lookup
    /// could never match anything, and a returning peer's stored token was always
    /// rejected as "Geçersiz bağlantı kodu", forcing a fresh PIN every single time. This
    /// drives a genuine second handshake (not the `knownPeerId` live-connection
    /// short-circuit from the test above) using only the previously-issued token, the
    /// same way `AutoReconnectService.acceptLoop`/`reconnect` do after an app restart.
    func testTokenOnlyReconnectSucceedsWithoutAnyLiveConnectionOrPin() async throws {
        let firstPort = nextPort()
        let code = "777123"

        async let firstReceiverTask = PairingService.awaitIncoming(port: firstPort, interface: nil, expectedCode: code)
        try await Task.sleep(nanoseconds: 250_000_000)
        let firstSender = try await PairingService.connect(host: "127.0.0.1", port: firstPort, interface: nil, connectionCode: code)
        let firstReceiver = try await firstReceiverTask
        let peerId = firstSender.id
        addTeardownBlock { TrustedPeerStore.remove(id: peerId) }

        guard let trusted = TrustedPeerStore.find(id: peerId) else {
            return XCTFail("First handshake never persisted trust")
        }

        // Tear down both live connections entirely so the next attempt cannot reuse
        // them via `knownPeerId` — it must re-authenticate using only `trusted.token`.
        ConnectionManager.shared.remove(firstSender)
        ConnectionManager.shared.remove(firstReceiver)

        let secondPort = nextPort()
        // `expectedCode: ""` mirrors `AutoReconnectService.acceptLoop` exactly: no PIN
        // is ever displayed for a silent reconnect, so only a valid stored token can
        // possibly get through.
        async let secondReceiverTask = PairingService.awaitIncoming(port: secondPort, interface: nil, expectedCode: "")
        try await Task.sleep(nanoseconds: 250_000_000)

        let reconnected = try await PairingService.connect(
            host: "127.0.0.1", port: secondPort, interface: nil, connectionCode: trusted.token
        )
        let secondReceiver = try await secondReceiverTask
        trackForCleanup(reconnected, secondReceiver)

        XCTAssertEqual(reconnected.id, peerId, "A token-based reconnect must resolve back to the same stable pairing identity")
        XCTAssertEqual(secondReceiver.id, peerId)
    }

    /// Regression test for the exact bug reported live: "gönderici: nw error 53 socket
    /// disconnected, alıcı: Beklenmeyen mesaj alındı" a few seconds into a transfer.
    /// Root cause was `AutoReconnectService.acceptLoop` tearing its listener down and
    /// re-creating it after every single accepted connection (`awaitIncoming`'s
    /// single-shot design) — a second sender dialing in while the first was still
    /// mid-handshake had its already-accepted `NWConnection` silently dropped when that
    /// teardown happened. This drives two real, concurrent dialers at one shared,
    /// persistent listener exactly the way `acceptLoop` now does, and requires BOTH to
    /// complete successfully.
    func testPersistentListenerAcceptsTwoConcurrentDialersWithoutDroppingEither() async throws {
        // Establish two independent trusted peers first, purely to get two real,
        // distinct stored tokens to reconnect with.
        func pairOnce(code: String) async throws -> TrustedPeer {
            let port = nextPort()
            async let receiverTask = PairingService.awaitIncoming(port: port, interface: nil, expectedCode: code)
            try await Task.sleep(nanoseconds: 250_000_000)
            let sender = try await PairingService.connect(host: "127.0.0.1", port: port, interface: nil, connectionCode: code)
            let receiver = try await receiverTask
            trackForCleanup(sender, receiver)
            guard let trusted = TrustedPeerStore.find(id: sender.id) else {
                throw XCTSkip("Setup pairing never persisted trust")
            }
            return trusted
        }

        let peer1 = try await pairOnce(code: "101010")
        let peer2 = try await pairOnce(code: "202020")
        addTeardownBlock { TrustedPeerStore.remove(id: peer1.id); TrustedPeerStore.remove(id: peer2.id) }

        let sharedPort = nextPort()
        let sharedListener = TransferService()
        let connections = try await sharedListener.startPersistentListening(port: sharedPort, interface: nil)
        addTeardownBlock { @MainActor in sharedListener.close() }

        // Drain the shared listener exactly like `AutoReconnectService.handleIncomingReconnect`
        // does: sequentially, one `acceptAndValidateHello` per connection, off the SAME
        // never-torn-down listener.
        let drainTask = Task { () -> [UUID] in
            var pairingIds: [UUID] = []
            for await connection in connections {
                let inbound = TransferService()
                if let handshake = try? await inbound.acceptAndValidateHello(connection, expectedCode: "") {
                    pairingIds.append(handshake.pairingId)
                }
                if pairingIds.count == 2 { break }
            }
            return pairingIds
        }

        try await Task.sleep(nanoseconds: 150_000_000) // let the listener settle before both dial in together

        async let dial1 = TransferService().connectAndHandshake(
            host: "127.0.0.1", port: sharedPort, interface: nil, connectionCode: peer1.token
        )
        async let dial2 = TransferService().connectAndHandshake(
            host: "127.0.0.1", port: sharedPort, interface: nil, connectionCode: peer2.token
        )
        _ = try await (dial1, dial2)

        let acceptedPairingIds = await drainTask.value
        XCTAssertEqual(
            Set(acceptedPairingIds), Set([peer1.id, peer2.id]),
            "Both concurrent dialers must be accepted — neither dropped by a listener teardown"
        )
    }
}
