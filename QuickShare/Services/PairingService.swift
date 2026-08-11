import Foundation

/// Orchestrates the dual-socket pairing handshake and produces a ready `PeerConnection`,
/// registering it in `ConnectionManager.shared` and persisting trust so the PIN is only
/// ever needed once per peer (§ auto-reconnect).
///
/// Wiring is symmetric by construction: the side that dials first (`connect`) ends up with
/// that first connection as its `outbound` (it dialed, so it can send) while the side that was
/// listening (`awaitIncoming`) sees the very same connection as its `inbound` (it accepted, so
/// it receives). The second connection — the listener's side dialing back on the ephemeral
/// `listenPort` from the hello — is the mirror image: `outbound` for the listener, `inbound`
/// for the original dialer. The same dance repeats once more, ×4, for the parallel data pool:
/// the listener opens `controlPort+1…+N` and signals readiness over the (already-connected)
/// control pair; only then does the dialer connect to all N concurrently — connecting before
/// the listener is actually listening would just fail.
@MainActor
enum PairingService {
    /// `connectionCode` is either a freshly-displayed PIN (first pairing) or a stored
    /// `TrustedPeer.token` (reconnect) — the listener accepts either.
    /// `knownPeerId` — when this is a reconnect to an already-`TrustedPeer`, pass its stable
    /// id so the placeholder registers under the REAL identity from the start. Without it,
    /// `ConnectionManager` can't dedupe against a concurrent `AutoReconnectService` attempt
    /// for the same peer until this handshake fully completes — leaving two live socket sets
    /// (and two `beginListeningForManifests` loops) racing each other in the meantime, which
    /// surfaces as `unexpectedMessage` on whichever socket a frame lands on.
    static func connect(
        host: String, port: UInt16, interface: NetworkInterface?, connectionCode: String,
        knownPeerId: UUID? = nil, onStatus: ((String) -> Void)? = nil
    ) async throws -> PeerConnection {
        if let knownPeerId, let existing = ConnectionManager.shared.connection(for: knownPeerId) {
            switch existing.state {
            case .failed, .closed:
                break // Stale — fine to supersede below.
            default:
                // Another attempt for this same peer (e.g. AutoReconnectService) is already
                // live or in flight — don't duel it with a second socket set for the same
                // identity, just hand back what's already there.
                return existing
            }
        }

        let inbound = TransferService()
        let outbound = TransferService()
        let placeholder = PeerConnection(
            id: knownPeerId ?? UUID(), peerName: host, peerHost: host, outbound: outbound, inbound: inbound
        )
        ConnectionManager.shared.add(placeholder)

        do {
            onStatus?("Yerel dinleyici başlatılıyor…")
            let listenPort = try await inbound.startListening(port: 0, interface: interface)

            let ack = try await outbound.connectAndHandshake(
                host: host, port: port, interface: interface, connectionCode: connectionCode,
                listenPort: listenPort, onStatus: onStatus
            )

            onStatus?("Karşı bağlantı bekleniyor…")
            try await inbound.acceptNextConnection()

            TrustedPeerStore.upsert(TrustedPeer(
                id: ack.pairingId, name: ack.listenerName, host: host, port: port,
                token: ack.token, createdAt: Date(), lastConnectedAt: Date()
            ))

            onStatus?("Paralel veri kanalları açılıyor…")
            _ = try await inbound.receiveRawFrame() // listener's "I'm listening on +1…+N" signal
            let dataPool = try await dialDataChannels(host: host, controlPort: port, interface: interface)

            let peer = PeerConnection(
                id: ack.pairingId, peerName: ack.listenerName, peerHost: host,
                outbound: outbound, inbound: inbound, dataPool: dataPool
            )
            peer.state = .idle
            // Not `beginListeningForManifests()` here: the legacy wizard flow (Send/Receive
            // screens) still drives this specific handshake's first transfer by calling
            // `receiveManifest`/`sendManifest` directly — starting the background listener
            // immediately would race it for the same socket. Callers that don't have a
            // wizard transfer already in flight (auto-reconnect, tray-initiated) start it
            // themselves once they know no one else is reading from `inbound`.
            ConnectionManager.shared.removeWithoutClosing(placeholder)
            ConnectionManager.shared.add(peer)
            return peer
        } catch {
            placeholder.state = .failed(error.localizedDescription)
            throw error
        }
    }

    static func awaitIncoming(
        port: UInt16, interface: NetworkInterface?, expectedCode: String,
        onStatus: ((String) -> Void)? = nil
    ) async throws -> PeerConnection {
        let inbound = TransferService()
        let handshake = try await inbound.awaitIncomingHello(
            port: port, interface: interface, expectedCode: expectedCode, onStatus: onStatus
        )
        return try await completeIncomingPairing(
            inbound: inbound, handshake: handshake, controlPort: port, interface: interface, onStatus: onStatus
        )
    }

    /// The rest of a pairing once the hello handshake has already been validated and
    /// acknowledged on `inbound` — dials back on the reverse socket, brings up the
    /// parallel data-channel pool, and persists trust. Shared by `awaitIncoming`'s
    /// single-shot listener and `AutoReconnectService.acceptLoop`'s persistent one, so
    /// both go through the exact same completion logic.
    static func completeIncomingPairing(
        inbound: TransferService, handshake: TransferService.IncomingHandshake, controlPort: UInt16,
        interface: NetworkInterface?, onStatus: ((String) -> Void)? = nil
    ) async throws -> PeerConnection {
        let hello = handshake.hello
        let peerHost = inbound.remoteHost ?? ""
        let outbound = TransferService()
        let placeholder = PeerConnection(
            id: handshake.pairingId, peerName: hello.computerName, peerHost: peerHost,
            outbound: outbound, inbound: inbound
        )
        ConnectionManager.shared.add(placeholder)

        do {
            guard hello.listenPort != 0, !peerHost.isEmpty else {
                throw HandshakeError.unexpectedMessage
            }
            onStatus?("Geri bağlantı kuruluyor…")
            try await outbound.connectRaw(host: peerHost, port: hello.listenPort, interface: interface)

            TrustedPeerStore.upsert(TrustedPeer(
                id: handshake.pairingId, name: hello.computerName, host: peerHost, port: hello.listenPort,
                token: handshake.issuedToken, createdAt: Date(), lastConnectedAt: Date()
            ))

            onStatus?("Paralel veri kanalları açılıyor…")
            let dataPool = try await listenForDataChannels(controlPort: controlPort, interface: interface) {
                // Only signal "ready" once every data listener is actually up.
                try await outbound.sendRawFrame(Frame(type: .acknowledge, payload: Data()))
            }
            placeholder.dataPool = dataPool

            placeholder.state = .idle
            return placeholder
        } catch {
            placeholder.state = .failed(error.localizedDescription)
            throw error
        }
    }

    /// Dials a previously-paired Mac using its stored token — no PIN prompt. Always targets
    /// `TransferConstants.autoReconnectPort`, the dedicated port `AutoReconnectService`
    /// listens on for silent reconnects, regardless of whatever port the original manual
    /// pairing happened to use.
    static func reconnect(
        to peer: TrustedPeer, interface: NetworkInterface?, onStatus: ((String) -> Void)? = nil
    ) async throws -> PeerConnection {
        try await connect(
            host: peer.host, port: TransferConstants.autoReconnectPort, interface: interface,
            connectionCode: peer.token, knownPeerId: peer.id, onStatus: onStatus
        )
    }

    private static func dialDataChannels(
        host: String, controlPort: UInt16, interface: NetworkInterface?
    ) async throws -> DataChannelPool {
        let channels = (0..<TransferConstants.dataChannelCount).map { _ in TransferService() }
        do {
            try await withThrowingTaskGroup(of: Void.self) { group in
                for (index, channel) in channels.enumerated() {
                    guard let port = TransferConstants.dataChannelPort(controlPort: controlPort, index: index) else {
                        throw HandshakeError.unexpectedMessage
                    }
                    group.addTask { try await channel.connectRaw(host: host, port: port, interface: interface) }
                }
                try await group.waitForAll()
            }
        } catch {
            channels.forEach { $0.close() }
            throw error
        }
        return DataChannelPool(channels: channels)
    }

    private static func listenForDataChannels(
        controlPort: UInt16, interface: NetworkInterface?, onListening: () async throws -> Void
    ) async throws -> DataChannelPool {
        let channels = (0..<TransferConstants.dataChannelCount).map { _ in TransferService() }
        do {
            for (index, channel) in channels.enumerated() {
                guard let port = TransferConstants.dataChannelPort(controlPort: controlPort, index: index) else {
                    throw HandshakeError.unexpectedMessage
                }
                _ = try await channel.startListening(port: port, interface: interface)
            }
            try await onListening()
            try await withThrowingTaskGroup(of: Void.self) { group in
                for channel in channels {
                    group.addTask { try await channel.acceptNextConnection() }
                }
                try await group.waitForAll()
            }
        } catch {
            channels.forEach { $0.close() }
            throw error
        }
        return DataChannelPool(channels: channels)
    }
}
