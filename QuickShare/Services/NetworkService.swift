import Foundation
import Network

enum NetworkServiceError: LocalizedError {
    case notConnected
    case listenerFailed(Error)
    case connectFailed(Error)
    case sendFailed(Error)
    case receiveFailed(Error)

    /// Without this, every network failure reaches the UI as an opaque
    /// "QuickShare.NetworkServiceError error N" — the underlying `NWError` (connection
    /// refused, host unreachable, timed out, …) that actually explains what happened
    /// gets swallowed by Swift's default enum-to-NSError bridging.
    var errorDescription: String? {
        switch self {
        case .notConnected:
            return "Bağlantı yok."
        case .listenerFailed(let error):
            return "Dinleyici başlatılamadı: \(error.localizedDescription)"
        case .connectFailed(let error):
            return "Bağlantı kurulamadı: \(error.localizedDescription)"
        case .sendFailed(let error):
            return "Veri gönderilemedi: \(error.localizedDescription)"
        case .receiveFailed(let error):
            return "Veri alınamadı: \(error.localizedDescription)"
        }
    }
}

private final class ResumeGuard: @unchecked Sendable {
    private let lock = NSLock()
    private var didResume = false

    func tryResume() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        guard !didResume else { return false }
        didResume = true
        return true
    }
}

final class NetworkService: @unchecked Sendable {
    private var connection: NWConnection?
    private var listener: NWListener?
    private let queue = DispatchQueue(label: "com.muhammet.quickshare.network")

    /// Disables Nagle's algorithm. Without this, the OS can hold small writes back for
    /// up to ~40ms waiting to coalesce them with pending ACKs (the classic Nagle +
    /// delayed-ACK interaction) — invisible on a handful of large chunks, but brutal
    /// across thousands of small protocol/metadata frames (exactly the "many tiny
    /// files" case), where it single-handedly dominates transfer time.
    ///
    /// Keepalive is what turns a peer going to sleep / dropping off Wi-Fi into a timely,
    /// clean `.failed` connection state instead of a read that hangs forever — without
    /// it, a dead peer is only ever discovered when the OS's own multi-minute TCP
    /// retransmission timeout finally gives up, which reads to the user as a random,
    /// silent freeze rather than a reported "connection lost" error.
    private static func lowLatencyTCPParameters() -> NWParameters {
        let tcpOptions = NWProtocolTCP.Options()
        tcpOptions.noDelay = true
        tcpOptions.enableKeepalive = true
        tcpOptions.keepaliveIdle = 5
        tcpOptions.keepaliveInterval = 3
        tcpOptions.keepaliveCount = 3
        tcpOptions.connectionTimeout = 10
        return NWParameters(tls: nil, tcp: tcpOptions)
    }

    func connect(host: String, port: UInt16, interface: NetworkInterface?) async throws {
        let params = Self.lowLatencyTCPParameters()
        if let interface, let iface = await matchingInterface(named: interface.id) {
            params.requiredInterface = iface
        }

        let nwConnection = NWConnection(
            host: NWEndpoint.Host(host),
            port: NWEndpoint.Port(rawValue: port) ?? NWEndpoint.Port(rawValue: TransferConstants.defaultPort)!,
            using: params
        )
        connection = nwConnection

        let resumeGuard = ResumeGuard()
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            nwConnection.stateUpdateHandler = { (state: NWConnection.State) in
                switch state {
                case .ready:
                    if resumeGuard.tryResume() { continuation.resume() }
                case .failed(let error):
                    if resumeGuard.tryResume() { continuation.resume(throwing: NetworkServiceError.connectFailed(error)) }
                case .cancelled:
                    if resumeGuard.tryResume() { continuation.resume(throwing: NetworkServiceError.connectFailed(NetworkServiceError.notConnected)) }
                default:
                    break
                }
            }
            nwConnection.start(queue: queue)
        }
    }

    /// Starts listening and resolves once the listener reaches `.ready`, returning both the
    /// accepted-connection stream and the actual bound port — needed because the second leg of
    /// a pairing binds with `port: 0` (OS-assigned ephemeral) and must report back what it got.
    func listen(port: UInt16, interface: NetworkInterface?) async throws -> (connections: AsyncStream<NWConnection>, port: UInt16) {
        let params = Self.lowLatencyTCPParameters()
        if let interface, let iface = await matchingInterface(named: interface.id) {
            params.requiredInterface = iface
        }

        let nwListener = try NWListener(using: params, on: NWEndpoint.Port(rawValue: port) ?? NWEndpoint.Port(rawValue: TransferConstants.defaultPort)!)
        listener = nwListener

        let (stream, streamContinuation) = AsyncStream<NWConnection>.makeStream()
        nwListener.newConnectionHandler = { connection in
            streamContinuation.yield(connection)
        }

        let resumeGuard = ResumeGuard()
        let boundPort: UInt16 = try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<UInt16, Error>) in
            nwListener.stateUpdateHandler = { state in
                switch state {
                case .ready:
                    if resumeGuard.tryResume() {
                        continuation.resume(returning: nwListener.port?.rawValue ?? port)
                    }
                case .failed(let error):
                    streamContinuation.finish()
                    if resumeGuard.tryResume() {
                        continuation.resume(throwing: NetworkServiceError.listenerFailed(error))
                    }
                case .cancelled:
                    streamContinuation.finish()
                    if resumeGuard.tryResume() {
                        continuation.resume(throwing: NetworkServiceError.listenerFailed(NetworkServiceError.notConnected))
                    }
                default:
                    break
                }
            }
            nwListener.start(queue: queue)
        }

        return (stream, boundPort)
    }

    func accept(_ nwConnection: NWConnection) {
        connection = nwConnection
        nwConnection.start(queue: queue)
    }

    /// The peer's address for the active connection, e.g. so a receiver can dial the sender
    /// back on a different port to open the reverse-direction socket of a pairing.
    var remoteHost: String? {
        guard let connection else { return nil }
        guard case let .hostPort(host, _) = connection.endpoint else { return nil }
        switch host {
        case .name(let name, _):
            return name
        case .ipv4(let address):
            return address.debugDescription
        case .ipv6(let address):
            let description = address.debugDescription
            if let percentIndex = description.firstIndex(of: "%") {
                return String(description[description.startIndex..<percentIndex])
            }
            return description
        @unknown default:
            return nil
        }
    }

    func send(_ data: Data) async throws {
        guard let connection else { throw NetworkServiceError.notConnected }
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            connection.send(
                content: data,
                completion: .contentProcessed { error in
                    if let error {
                        continuation.resume(throwing: NetworkServiceError.sendFailed(error))
                    } else {
                        continuation.resume()
                    }
                }
            )
        }
    }

    func receiveExactly(_ count: Int) async throws -> Data {
        guard let connection else { throw NetworkServiceError.notConnected }
        guard count > 0 else { return Data() }

        return try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Data, Error>) in
            connection.receive(minimumIncompleteLength: count, maximumLength: count) { data, _, isComplete, error in
                if let error {
                    continuation.resume(throwing: NetworkServiceError.receiveFailed(error))
                } else if let data, data.count == count {
                    continuation.resume(returning: data)
                } else if isComplete {
                    continuation.resume(throwing: FrameError.connectionClosed)
                } else {
                    continuation.resume(throwing: FrameError.connectionClosed)
                }
            }
        }
    }

    func sendFrame(_ frame: Frame) async throws {
        try await send(frame.encoded)
    }

    func receiveFrame() async throws -> Frame {
        let header = try await receiveExactly(Frame.headerSize)
        let (type, length) = try Frame.decodeHeader(header)
        let payload = length > 0 ? try await receiveExactly(Int(length)) : Data()
        return Frame(type: type, payload: payload)
    }

    /// Cancels only the listener, leaving an already-accepted `connection` (if any)
    /// untouched. `NWListener` never releases its port on its own — without this, a port
    /// can only ever be listened on once per process lifetime, breaking any second
    /// "start listening" attempt or repeated auto-reconnect accept.
    func stopListening() {
        listener?.cancel()
        listener = nil
    }

    func close() {
        connection?.cancel()
        connection = nil
        listener?.cancel()
        listener = nil
    }

    /// Non-blocking: waits for one path update from `NWPathMonitor`, never stalls the caller's thread.
    private func matchingInterface(named name: String) async -> NWInterface? {
        await withCheckedContinuation { (continuation: CheckedContinuation<NWInterface?, Never>) in
            let monitor = NWPathMonitor()
            let resumeGuard = ResumeGuard()
            monitor.pathUpdateHandler = { path in
                guard resumeGuard.tryResume() else { return }
                let match = path.availableInterfaces.first { $0.name == name }
                monitor.cancel()
                continuation.resume(returning: match)
            }
            monitor.start(queue: queue)
        }
    }
}
