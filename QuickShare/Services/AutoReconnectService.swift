import Foundation
import Network

/// Runs for the app's lifetime: accepts reconnects from already-trusted peers on the
/// default port with no PIN prompt, and proactively dials every stored `TrustedPeer` at
/// launch. This is what makes pairing a one-time thing — after the first PIN exchange,
/// both Macs reconnect automatically whenever the app is running.
@MainActor
final class AutoReconnectService {
    static let shared = AutoReconnectService()

    /// How often the reconnect sweep re-checks every trusted peer. Short enough that a
    /// peer dropped mid-session (caught by `NetworkService`'s TCP keepalive within
    /// ~14s) or one that was simply offline at launch gets picked back up within
    /// seconds — long enough not to hammer the LAN with connection attempts.
    private static let retryIntervalNanos: UInt64 = 5_000_000_000

    private var didStart = false
    /// Peers with a dial currently in flight — without this, two overlapping sweeps
    /// (e.g. one running long while the next 5s tick fires) would each start their own
    /// `PairingService.reconnect` for the same peer, racing two socket sets exactly
    /// like the concurrent-attempt problem `PairingService.connect`'s `knownPeerId`
    /// dedup already guards against on the receiving end.
    private var reconnectingPeerIds: Set<UUID> = []

    private init() {}

    func start(interface: NetworkInterface?) {
        guard !didStart else { return }
        didStart = true

        Task { await acceptLoop(interface: interface) }
        Task { await reconnectLoop(interface: interface) }
    }

    /// Keeps ONE listener open on `autoReconnectPort` for as long as this succeeds,
    /// processing every incoming reconnect through it one at a time — critically,
    /// never tearing the listener down between connections. `PairingService.awaitIncoming`
    /// (used by the manual pairing wizard) listens, accepts exactly one connection, and
    /// closes the listener again; fine for a single expected sender, but on this
    /// shared, long-lived port a second sender dialing in while the first is still
    /// mid-handshake would have its connection silently dropped when that teardown/
    /// re-listen cycle happens — surfacing as "nw error 53 socket disconnected" on the
    /// sender and "unexpectedMessage" on the receiver. Processing sequentially (rather
    /// than spawning a task per connection) also keeps this simple: two pairings never
    /// race to bind the same deterministic data-channel ports off this same control port.
    private func acceptLoop(interface: NetworkInterface?) async {
        while true {
            do {
                let listener = TransferService()
                let connections = try await listener.startPersistentListening(
                    port: TransferConstants.autoReconnectPort, interface: interface
                )
                for await connection in connections {
                    await handleIncomingReconnect(connection, interface: interface)
                }
                // Stream ended — the listener itself failed/was cancelled; fall through and retry.
            } catch {
                // Listen setup itself failed (e.g. port transiently unavailable).
            }
            try? await Task.sleep(nanoseconds: 2_000_000_000)
        }
    }

    /// No PIN is ever displayed passively, so `expectedCode: ""` can never match a real
    /// pairing attempt — only a peer presenting a previously-issued `TrustedPeer.token`
    /// gets through here.
    private func handleIncomingReconnect(_ connection: NWConnection, interface: NetworkInterface?) async {
        let inbound = TransferService()
        do {
            let handshake = try await inbound.acceptAndValidateHello(connection, expectedCode: "")
            let peer = try await PairingService.completeIncomingPairing(
                inbound: inbound, handshake: handshake, controlPort: TransferConstants.autoReconnectPort, interface: interface
            )
            peer.state = .idle
            peer.beginListeningForManifests()
        } catch {
            inbound.close()
        }
    }

    /// Runs for the app's lifetime, not just at launch: every sweep re-dials any
    /// trusted peer that isn't currently connected — offline-at-launch, or dropped
    /// (`.failed`/`.closed`) sometime during the session — so reconnection never
    /// requires the user to relaunch the app or re-enter Send/Receive manually.
    private func reconnectLoop(interface: NetworkInterface?) async {
        while true {
            dialAllTrustedPeers(interface: interface)
            try? await Task.sleep(nanoseconds: Self.retryIntervalNanos)
        }
    }

    /// Fires one independent `Task` per peer instead of a `TaskGroup` — each dial hops
    /// through `PairingService`'s own `@MainActor` isolation anyway, so nothing is lost
    /// by not awaiting them together, and it lets `reconnectLoop`'s sweep move on to the
    /// next tick without blocking on however long an unreachable peer takes to time out.
    private func dialAllTrustedPeers(interface: NetworkInterface?) {
        let peersToDial = TrustedPeerStore.all().filter { peer in
            guard !reconnectingPeerIds.contains(peer.id) else { return false }
            switch ConnectionManager.shared.connection(for: peer.id)?.state {
            case nil, .failed, .closed: return true
            default: return false
            }
        }
        guard !peersToDial.isEmpty else { return }
        peersToDial.forEach { reconnectingPeerIds.insert($0.id) }

        for peer in peersToDial {
            Task { [weak self] in
                defer { self?.reconnectingPeerIds.remove(peer.id) }
                if let connection = try? await PairingService.reconnect(to: peer, interface: interface) {
                    connection.beginListeningForManifests()
                }
            }
        }
    }
}
