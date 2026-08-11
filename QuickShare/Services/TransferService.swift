import Foundation
import Network

enum HandshakeError: LocalizedError {
    case unsupportedProtocolVersion
    case invalidConnectionCode
    case unexpectedMessage

    var errorDescription: String? {
        switch self {
        case .unsupportedProtocolVersion: return "Karşı taraf uyumsuz protokol sürümü kullanıyor."
        case .invalidConnectionCode: return "Bağlantı kodu hatalı."
        case .unexpectedMessage: return "Beklenmeyen mesaj alındı."
        }
    }
}

/// Lets a `FileHandle` cross into a `Task.detached` closure. Safe here because sender and
/// receiver only ever have one read (or one write) in flight at a time — the async-let /
/// pendingWrite bookkeeping around each use enforces that — never truly concurrent access.
private final class FileHandleBox: @unchecked Sendable {
    private let handle: FileHandle
    private let lock = NSLock()
    init(_ handle: FileHandle) { self.handle = handle }
    func read() throws -> Data? { try handle.read(upToCount: TransferConstants.chunkSize) }
    /// The throwing `write(contentsOf:)`, not the legacy `write(_:)` — the latter can
    /// raise an uncatchable Objective-C exception (hard crash) on failures like a full
    /// disk instead of surfacing a Swift error.
    func write(_ data: Data) throws { try handle.write(contentsOf: data) }
    /// Positional write for parallel-part downloads: several data channels can call
    /// this concurrently on the same handle, so the seek+write pair is locked — brief,
    /// since disk writes are fast next to the network reads that dominate wall time.
    func write(at offset: UInt64, data: Data) throws {
        lock.lock()
        defer { lock.unlock() }
        try handle.seek(toOffset: offset)
        try handle.write(contentsOf: data)
    }
}

/// Thread-safe accumulator for progress across concurrently-running file parts.
private actor ProgressCounter {
    private var value: UInt64 = 0
    func add(_ delta: UInt64) -> UInt64 {
        value += delta
        return value
    }
}

/// Lets a plain (non-`Sendable`) progress closure — typically MainActor-isolated,
/// mutating `appState.progress` directly — cross into the `@Sendable` closures required
/// by parallel-part `TaskGroup`s. Always hops back to MainActor before calling it, so
/// the `@unchecked` is sound even though the compiler can't see that itself.
private final class ProgressSink: @unchecked Sendable {
    private let callback: @MainActor (UInt64) -> Void
    init(_ callback: @escaping @MainActor (UInt64) -> Void) { self.callback = callback }
    func send(_ value: UInt64) {
        let callback = callback
        Task { @MainActor in callback(value) }
    }
}

@MainActor
final class TransferService {
    private let network = NetworkService()
    private var pendingConnections: AsyncStream<NWConnection>?

    /// The remote peer's address for the currently-active connection, if any.
    var remoteHost: String? { network.remoteHost }

    /// Starts listening (port 0 = OS-assigned ephemeral) and returns the actual bound port,
    /// without waiting for a connection. Pair with `acceptNextConnection()`.
    func startListening(port: UInt16, interface: NetworkInterface?) async throws -> UInt16 {
        let (connections, boundPort) = try await network.listen(port: port, interface: interface)
        pendingConnections = connections
        return boundPort
    }

    /// Consumes the next connection accepted by a listener started via `startListening`,
    /// wiring it up as this instance's active socket. Used for the reverse leg of a pairing,
    /// where the connection code was already validated on the paired direction, so no hello
    /// handshake is repeated here.
    func acceptNextConnection() async throws {
        guard let pendingConnections else { throw HandshakeError.unexpectedMessage }
        for await connection in pendingConnections {
            network.accept(connection)
            network.stopListening()
            return
        }
        throw HandshakeError.unexpectedMessage
    }

    /// Dials out with no hello/handshake frames — used to open the reverse-direction socket
    /// of a pairing once the connection code has already been validated on the first socket.
    func connectRaw(host: String, port: UInt16, interface: NetworkInterface?) async throws {
        try await network.connect(host: host, port: port, interface: interface)
    }

    @discardableResult
    func connectAndHandshake(
        host: String, port: UInt16, interface: NetworkInterface?, connectionCode: String,
        listenPort: UInt16 = 0,
        onStatus: ((String) -> Void)? = nil
    ) async throws -> AcknowledgeMessage {
        onStatus?("Arayüz eşleştiriliyor…")
        onStatus?("TCP bağlantısı kuruluyor…")
        try await network.connect(host: host, port: port, interface: interface)

        let hello = HelloMessage(
            protocolVersion: TransferConstants.protocolVersion,
            computerName: Host.current().localizedName ?? "Mac",
            osVersion: ProcessInfo.processInfo.operatingSystemVersionString,
            architecture: architecture,
            connectionCode: connectionCode,
            listenPort: listenPort,
            senderPeerId: LocalIdentity.id
        )
        let payload = try JSONEncoder().encode(hello)
        onStatus?("Bağlantı kodu doğrulanıyor…")
        try await network.sendFrame(Frame(type: .hello, payload: payload))

        onStatus?("Karşı tarafın yanıtı bekleniyor…")
        let response = try await network.receiveFrame()
        switch response.type {
        case .acknowledge:
            return try JSONDecoder().decode(AcknowledgeMessage.self, from: response.payload)
        case .error:
            let error = try JSONDecoder().decode(ErrorMessage.self, from: response.payload)
            throw NSError(domain: "QuickShare", code: 1, userInfo: [NSLocalizedDescriptionKey: error.message])
        default:
            throw HandshakeError.unexpectedMessage
        }
    }

    struct IncomingHandshake {
        let hello: HelloMessage
        /// Freshly issued on every successful handshake (first pairing or reconnect) —
        /// both sides store it and present it next time instead of the human PIN.
        let issuedToken: String
        /// Stable identity for this pairing, shared by both sides.
        let pairingId: UUID
    }

    /// `expectedCode` is the PIN currently shown on screen for a brand-new pairing. A
    /// returning peer skips that entirely by presenting its stored `TrustedPeer.token`
    /// instead — found by matching that token directly against `TrustedPeerStore`
    /// (entries are keyed by the shared pairing id, not by either side's stable
    /// `LocalIdentity.id`, so the token itself is the only reliable lookup key here).
    /// Either credential is accepted.
    ///
    /// Single-shot: listens, accepts exactly one connection, and tears the listener
    /// down again. Fine for the manual pairing wizard (one PIN entry, one sender
    /// expected), but wrong for a long-lived shared port — see
    /// `startPersistentListening`/`acceptAndValidateHello` for that case.
    func awaitIncomingHello(
        port: UInt16, interface: NetworkInterface?, expectedCode: String,
        onStatus: ((String) -> Void)? = nil
    ) async throws -> IncomingHandshake {
        onStatus?("Dinleyici başlatılıyor…")
        let connections = try await startPersistentListening(port: port, interface: interface)

        // `NWListener` only ever releases its port via `stopListening()` — any early
        // return (malformed frame, decode failure, cancellation) below MUST still close
        // it, or the port stays bound forever and every subsequent listen attempt on it
        // fails silently.
        do {
            onStatus?("Gönderen Mac bekleniyor…")
            for await connection in connections {
                do {
                    let handshake = try await acceptAndValidateHello(connection, expectedCode: expectedCode, onStatus: onStatus)
                    network.stopListening()
                    return handshake
                } catch HelloRejection.protocolMismatch, HelloRejection.invalidCode {
                    continue // Bad attempt on this one connection — keep waiting for a valid sender.
                }
            }

            network.stopListening()
            throw HandshakeError.unexpectedMessage
        } catch {
            network.stopListening()
            throw error
        }
    }

    /// Starts listening and returns the raw connection stream without ever tearing the
    /// listener down on the caller's behalf — for a shared, long-lived port
    /// (`AutoReconnectService.acceptLoop`) where a second sender dialing in while the
    /// first is still mid-handshake must NOT have its connection dropped by a
    /// listener teardown/re-listen cycle (that raced as `nw error 53 socket
    /// disconnected` on the sender and `unexpectedMessage` on the receiver — two
    /// independent hellos landing on sockets that had already moved past hello
    /// processing). The caller is responsible for eventually calling `close()`.
    func startPersistentListening(port: UInt16, interface: NetworkInterface?) async throws -> AsyncStream<NWConnection> {
        let (connections, _) = try await network.listen(port: port, interface: interface)
        return connections
    }

    private enum HelloRejection: Error {
        case protocolMismatch
        case invalidCode
    }

    /// Validates one already-accepted connection's hello frame on THIS instance
    /// (`self` becomes that connection's dedicated `TransferService` — never call this
    /// more than once per instance). Used both by `awaitIncomingHello` for its
    /// single-shot loop and directly by `AutoReconnectService` against a
    /// `startPersistentListening` stream.
    func acceptAndValidateHello(
        _ connection: NWConnection, expectedCode: String, onStatus: ((String) -> Void)? = nil
    ) async throws -> IncomingHandshake {
        network.accept(connection)

        let frame = try await network.receiveFrame()
        guard frame.type == .hello else { throw HandshakeError.unexpectedMessage }
        let hello = try JSONDecoder().decode(HelloMessage.self, from: frame.payload)

        onStatus?("Bağlantı kodu doğrulanıyor…")
        guard hello.protocolVersion == TransferConstants.protocolVersion else {
            try await sendError("Uyumsuz protokol sürümü")
            throw HelloRejection.protocolMismatch
        }

        let existingTrust = TrustedPeerStore.all().first { $0.token == hello.connectionCode }
        let isKnownPeer = existingTrust != nil
        let isFreshPairing = hello.connectionCode == expectedCode
        guard isKnownPeer || isFreshPairing else {
            try await sendError("Geçersiz bağlantı kodu")
            throw HelloRejection.invalidCode
        }

        let issuedToken = UUID().uuidString
        let pairingId = existingTrust?.id ?? UUID()
        let ack = AcknowledgeMessage(
            listenerPeerId: LocalIdentity.id,
            listenerName: Host.current().localizedName ?? "Mac",
            token: issuedToken,
            pairingId: pairingId
        )
        try await network.sendFrame(Frame(type: .acknowledge, payload: try JSONEncoder().encode(ack)))
        return IncomingHandshake(hello: hello, issuedToken: issuedToken, pairingId: pairingId)
    }

    private func sendError(_ message: String) async throws {
        let payload = try JSONEncoder().encode(ErrorMessage(message: message))
        try await network.sendFrame(Frame(type: .error, payload: payload))
    }

    func close() {
        network.close()
    }

    /// Raw frame passthrough — used to drive a pooled data channel directly (it never
    /// goes through manifest/tree logic, just `.dataChunk` frames).
    func sendRawFrame(_ frame: Frame) async throws {
        try await network.sendFrame(frame)
    }

    func receiveRawFrame() async throws -> Frame {
        try await network.receiveFrame()
    }

    // MARK: - Manifest

    func sendManifest(_ manifest: MigrationManifest) async throws {
        try await network.sendFrame(Frame(type: .manifest, payload: try JSONEncoder().encode(manifest)))
    }

    func receiveManifest() async throws -> MigrationManifest {
        let frame = try await network.receiveFrame()
        guard frame.type == .manifest else { throw HandshakeError.unexpectedMessage }
        return try JSONDecoder().decode(MigrationManifest.self, from: frame.payload)
    }

    // MARK: - Resume (Phase 11)

    /// Sent by the receiver right after the user accepts the incoming manifest.
    func sendResumeInfo(completedPaths: Set<String>) async throws {
        let message = ResumeInfoMessage(completedPaths: Array(completedPaths))
        try await network.sendFrame(Frame(type: .skip, payload: try JSONEncoder().encode(message)))
    }

    /// Awaited by the sender right after the manifest is sent; used to skip already-completed files.
    func awaitResumeInfo() async throws -> Set<String> {
        let frame = try await network.receiveFrame()
        guard frame.type == .skip else { throw HandshakeError.unexpectedMessage }
        let message = try JSONDecoder().decode(ResumeInfoMessage.self, from: frame.payload)
        return Set(message.completedPaths)
    }

    // MARK: - Directory tree transfer (Phase 5)

    func sendTree(
        items: [MigrationItem],
        sourceOverrides: [String: URL],
        dataPool: DataChannelPool? = nil,
        onFileProgress: ((MigrationItem, UInt64) -> Void)? = nil,
        onFileComplete: ((MigrationItem) -> Void)? = nil,
        onFileFailed: ((MigrationItem, Error) -> Void)? = nil
    ) async throws {
        var pendingBatch: [MigrationItem] = []
        var pendingBatchBytes: UInt64 = 0

        func flushBatch() async throws {
            guard !pendingBatch.isEmpty else { return }
            let batch = pendingBatch
            pendingBatch = []
            pendingBatchBytes = 0
            try await sendFileBatch(batch, sourceOverrides: sourceOverrides, onFileComplete: onFileComplete, onFileFailed: onFileFailed)
        }

        for item in items {
            try Task.checkCancellation()
            switch item.type {
            case .directory:
                try await flushBatch()
                let message = DirectoryMessage(path: item.relativePath, permissions: item.permissions ?? 0o755)
                try await network.sendFrame(Frame(type: .directory, payload: try JSONEncoder().encode(message)))
            case .symlink:
                try await flushBatch()
                let message = SymlinkMessage(path: item.relativePath, target: item.linkTarget ?? "")
                try await network.sendFrame(Frame(type: .symlink, payload: try JSONEncoder().encode(message)))
            case .file:
                guard sourceOverrides[item.relativePath] != nil else {
                    onFileFailed?(item, MigrationError.cannotReadFile)
                    continue
                }
                // App-bundle tar placeholders are sized from a cheap directory-size
                // estimate at scan time (the real tar doesn't exist yet — see
                // MigrationScanner) and must never be batched: `sourceOverrides` points
                // at the `.app` bundle DIRECTORY for these, which the batch path can't
                // read as file bytes. A tiny app whose estimate happens to land under
                // the batch threshold would otherwise be routed there by mistake.
                let isAppBundleTar = item.relativePath.hasPrefix("Applications/") && item.relativePath.hasSuffix(".app.tar")
                guard isAppBundleTar || item.size > TransferConstants.batchEligibleFileSize || item.size == 0 else {
                    // (item.size > 0 && <= threshold) falls through to the batch path below.
                    if pendingBatchBytes + item.size > TransferConstants.batchMaxTotalBytes
                        || pendingBatch.count >= TransferConstants.batchMaxFileCount {
                        try await flushBatch()
                    }
                    pendingBatch.append(item)
                    pendingBatchBytes += item.size
                    continue
                }
                do {
                    try await flushBatch()
                    let fileURL = sourceOverrides[item.relativePath]!
                    do {
                        try await sendFile(
                            at: fileURL, relativePath: item.relativePath, dataPool: dataPool
                        ) { sent in
                            onFileProgress?(item, sent)
                        }
                        onFileComplete?(item)
                    } catch let recoverable as RecoverableFileError {
                        onFileFailed?(item, recoverable.underlying)
                    }
                    continue
                }
            }
        }
        try await flushBatch()
        try await network.sendFrame(Frame(type: .complete, payload: Data()))
    }

    /// Sends N small files as one metadata frame + one concatenated-bytes frame instead
    /// of N begin/data/end round trips. A read failure on any single entry drops just
    /// that entry from the batch (padded with zero bytes so offsets stay consistent) and
    /// is reported via `onFileFailed` — it never aborts the batch or the transfer.
    private func sendFileBatch(
        _ items: [MigrationItem], sourceOverrides: [String: URL],
        onFileComplete: ((MigrationItem) -> Void)?, onFileFailed: ((MigrationItem, Error) -> Void)?
    ) async throws {
        let expectedTotal = items.reduce(0) { $0 + Int($1.size) }
        let (entries, blob, succeeded, failed): ([FileBatchEntry], Data, [MigrationItem], [(MigrationItem, Error)]) =
            await Task.detached(priority: .userInitiated) {
                var entries: [FileBatchEntry] = []
                var blob = Data()
                blob.reserveCapacity(expectedTotal)
                var succeeded: [MigrationItem] = []
                var failed: [(MigrationItem, Error)] = []

                for item in items {
                    guard let fileURL = sourceOverrides[item.relativePath],
                          let contents = try? Data(contentsOf: fileURL), UInt64(contents.count) == item.size
                    else {
                        failed.append((item, MigrationError.cannotReadFile))
                        entries.append(FileBatchEntry(path: item.relativePath, size: 0, modifiedAt: item.modifiedAt, permissions: item.permissions))
                        continue
                    }
                    entries.append(FileBatchEntry(path: item.relativePath, size: item.size, modifiedAt: item.modifiedAt, permissions: item.permissions))
                    blob.append(contents)
                    succeeded.append(item)
                }
                return (entries, blob, succeeded, failed)
            }.value

        for (item, error) in failed { onFileFailed?(item, error) }

        let header = FileBatchHeader(entries: entries)
        try await network.sendFrame(Frame(type: .fileBatch, payload: try JSONEncoder().encode(header)))
        try await network.sendFrame(Frame(type: .fileData, payload: blob))

        for item in succeeded { onFileComplete?(item) }
    }

    /// Receives directory/symlink/file frames until `.complete`, writing under `destinationRoot`.
    func receiveTree(
        destinationRoot: URL,
        conflictPolicy: ConflictPolicy = .replace,
        session: (id: UUID, sourceHost: String, totalBytes: UInt64)? = nil,
        dataPool: DataChannelPool? = nil,
        onFileProgress: ((String, UInt64) -> Void)? = nil,
        onFileComplete: ((String) -> Void)? = nil,
        onFileFailed: ((String, Error) -> Void)? = nil
    ) async throws {
        while true {
            try Task.checkCancellation()
            let frame = try await network.receiveFrame()
            switch frame.type {
            case .directory:
                let message = try JSONDecoder().decode(DirectoryMessage.self, from: frame.payload)
                do {
                    let (base, remainder) = DestinationResolver.resolveRoot(relativePath: message.path, homeDirectory: destinationRoot)
                    let url = remainder.isEmpty ? base : try PathSanitizer.resolve(relativePath: remainder, root: base)
                    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
                    try? FileManager.default.setAttributes(
                        [.posixPermissions: NSNumber(value: message.permissions)],
                        ofItemAtPath: url.path
                    )
                } catch {
                    onFileFailed?(message.path, error)
                }
            case .symlink:
                let message = try JSONDecoder().decode(SymlinkMessage.self, from: frame.payload)
                do {
                    let (base, remainder) = DestinationResolver.resolveRoot(relativePath: message.path, homeDirectory: destinationRoot)
                    let url = try PathSanitizer.resolve(relativePath: remainder, root: base)
                    try FileManager.default.createDirectory(
                        at: url.deletingLastPathComponent(), withIntermediateDirectories: true
                    )
                    if FileManager.default.fileExists(atPath: url.path) {
                        try FileManager.default.removeItem(at: url)
                    }
                    try FileManager.default.createSymbolicLink(atPath: url.path, withDestinationPath: message.target)
                } catch {
                    onFileFailed?(message.path, error)
                }
            case .fileBegin:
                let begin = try JSONDecoder().decode(FileBeginMessage.self, from: frame.payload)
                do {
                    if begin.path.hasPrefix("Applications/"), begin.path.hasSuffix(".app.tar") {
                        try await receiveAppBundleTar(
                            begin: begin, destinationRoot: destinationRoot, conflictPolicy: conflictPolicy, dataPool: dataPool
                        ) { received in
                            onFileProgress?(begin.path, received)
                        }
                    } else {
                        _ = try await receiveFile(
                            begin: begin, destinationRoot: destinationRoot, conflictPolicy: conflictPolicy, dataPool: dataPool
                        ) { received in
                            onFileProgress?(begin.path, received)
                        }
                    }
                    if let session {
                        SessionStore.markCompleted(
                            sessionId: session.id, sourceHost: session.sourceHost,
                            totalBytes: session.totalBytes, path: begin.path
                        )
                    }
                    onFileComplete?(begin.path)
                } catch let recoverable as RecoverableFileError {
                    onFileFailed?(begin.path, recoverable.underlying)
                }
                // Any other error (network/protocol) propagates and ends the transfer.
            case .fileBatch:
                let header = try JSONDecoder().decode(FileBatchHeader.self, from: frame.payload)
                let dataFrame = try await network.receiveFrame()
                guard dataFrame.type == .fileData else { throw HandshakeError.unexpectedMessage }
                try await receiveFileBatch(
                    header: header, blob: dataFrame.payload, destinationRoot: destinationRoot,
                    conflictPolicy: conflictPolicy, session: session,
                    onFileComplete: onFileComplete, onFileFailed: onFileFailed
                )
            case .complete:
                if let session { SessionStore.clear(sessionId: session.id) }
                return
            default:
                throw HandshakeError.unexpectedMessage
            }
        }
    }

    /// Slices the concatenated blob per `header.entries` and writes each file — the
    /// receive-side counterpart of `sendFileBatch`. One entry's write failure is
    /// reported and skipped without affecting the rest of the batch.
    private func receiveFileBatch(
        header: FileBatchHeader, blob: Data, destinationRoot: URL, conflictPolicy: ConflictPolicy,
        session: (id: UUID, sourceHost: String, totalBytes: UInt64)?,
        onFileComplete: ((String) -> Void)?, onFileFailed: ((String, Error) -> Void)?
    ) async throws {
        // Each entry's slice position depends on every prior entry's declared size
        // being correct — a single bogus `entry.size` (peer bug, or a hostile "trusted"
        // peer) would otherwise misalign every subsequent slice and, past `blob`'s
        // actual bounds, crash the process outright (`Data.index(_:offsetBy:)`/
        // `subdata(in:)` both trap on an out-of-range index). Validating the declared
        // sizes sum to exactly `blob.count` up front — before any indexing happens —
        // makes every individual `Int(entry.size)` conversion and slice provably safe.
        let declaredTotal = header.entries.reduce(UInt64(0)) { $0 + $1.size }
        guard declaredTotal == UInt64(blob.count) else {
            throw MigrationError.protocolError
        }

        let results: [(FileBatchEntry, Result<Void, Error>)] = await Task.detached(priority: .userInitiated) {
            var results: [(FileBatchEntry, Result<Void, Error>)] = []
            var offset = blob.startIndex
            for entry in header.entries {
                guard entry.size > 0 else { continue }
                let end = blob.index(offset, offsetBy: Int(entry.size))
                let content = blob.subdata(in: offset..<end)
                offset = end

                do {
                    let (base, remainder) = DestinationResolver.resolveRoot(relativePath: entry.path, homeDirectory: destinationRoot)
                    let destination = try PathSanitizer.resolve(relativePath: remainder, root: base)
                    try FileManager.default.createDirectory(
                        at: destination.deletingLastPathComponent(), withIntermediateDirectories: true
                    )
                    if FileManager.default.fileExists(atPath: destination.path) {
                        if conflictPolicy == .skip {
                            results.append((entry, .success(())))
                            continue
                        }
                        let tempURL = destination.appendingPathExtension("quickshare-partial")
                        try content.write(to: tempURL)
                        _ = try FileManager.default.replaceItemAt(destination, withItemAt: tempURL)
                    } else {
                        try content.write(to: destination)
                    }

                    var attributes: [FileAttributeKey: Any] = [:]
                    if let modifiedAt = entry.modifiedAt { attributes[.modificationDate] = modifiedAt }
                    if let permissions = entry.permissions { attributes[.posixPermissions] = NSNumber(value: permissions) }
                    if !attributes.isEmpty {
                        try? FileManager.default.setAttributes(attributes, ofItemAtPath: destination.path)
                    }
                    results.append((entry, .success(())))
                } catch {
                    results.append((entry, .failure(error)))
                }
            }
            return results
        }.value

        for (entry, result) in results {
            switch result {
            case .success:
                if let session {
                    SessionStore.markCompleted(
                        sessionId: session.id, sourceHost: session.sourceHost,
                        totalBytes: session.totalBytes, path: entry.path
                    )
                }
                onFileComplete?(entry.path)
            case .failure(let error):
                onFileFailed?(entry.path, error)
            }
        }
    }

    // MARK: - Ad-hoc file list (Finder Services share)

    /// Sends a Finder-picked file/folder selection: an `AdHocFileListMessage` header
    /// (reusing the `.manifest` frame type, since `receiveTree` doesn't require a
    /// preceding manifest to function — it just dispatches frames until `.complete`)
    /// followed by the same directory/symlink/file frames `sendTree` already produces.
    func sendAdHocFiles(
        items: [MigrationItem],
        sourceOverrides: [String: URL],
        onFileProgress: ((MigrationItem, UInt64) -> Void)? = nil,
        onFileComplete: ((MigrationItem) -> Void)? = nil
    ) async throws {
        let totalBytes = items.reduce(UInt64(0)) { $0 + $1.size }
        let message = AdHocFileListMessage(items: items, totalBytes: totalBytes)
        try await network.sendFrame(Frame(type: .manifest, payload: try JSONEncoder().encode(message)))
        try await sendTree(
            items: items, sourceOverrides: sourceOverrides,
            onFileProgress: onFileProgress, onFileComplete: onFileComplete
        )
    }

    // MARK: - Single file transfer (Phase 4), parallel-part aware

    /// `relativePath` ending in "Applications/…/*.app.tar" is archived lazily right here
    /// — not ahead of time during scanning — so the manifest can be sent immediately and
    /// only the app whose turn has actually come pays the tar cost, exactly when it's
    /// about to be sent. `sourceOverrides[relativePath]` points at the `.app` bundle
    /// itself in that case, not a pre-made archive.
    func sendFile(
        at fileURL: URL, relativePath: String, dataPool: DataChannelPool? = nil,
        onProgress: (@MainActor (UInt64) -> Void)? = nil
    ) async throws {
        var actualURL = fileURL
        var tempCleanup: (() -> Void)?
        if relativePath.hasPrefix("Applications/"), relativePath.hasSuffix(".app.tar") {
            let tarURL: URL
            do {
                tarURL = try AppBundleArchiver.createTar(for: fileURL)
            } catch {
                try await network.sendFrame(Frame(type: .fileBegin, payload: try JSONEncoder().encode(
                    FileBeginMessage(path: relativePath, size: 0, modifiedAt: nil, permissions: nil)
                )))
                try await network.sendFrame(Frame(type: .fileEnd, payload: Data()))
                throw RecoverableFileError(underlying: MigrationError.cannotReadFile)
            }
            actualURL = tarURL
            tempCleanup = { try? FileManager.default.removeItem(at: tarURL) }
        }
        defer { tempCleanup?() }

        guard let attributes = try? FileManager.default.attributesOfItem(atPath: actualURL.path) else {
            throw RecoverableFileError(underlying: MigrationError.cannotReadFile)
        }
        let size = (attributes[.size] as? NSNumber)?.uint64Value ?? 0
        let modifiedAt = attributes[.modificationDate] as? Date
        let posix = (attributes[.posixPermissions] as? NSNumber)?.uint16Value

        // Sent before we know every part will succeed: a network failure here is fatal
        // (propagates as-is) but once this succeeds, the receiver is committed to
        // expecting data for this path — every path below MUST still send a matching
        // fileEnd so a source-side problem can't desync the control stream.
        let begin = FileBeginMessage(path: relativePath, size: size, modifiedAt: modifiedAt, permissions: posix)
        try await network.sendFrame(Frame(type: .fileBegin, payload: try JSONEncoder().encode(begin)))

        var transferError: Error?
        do {
            if let dataPool, !dataPool.channels.isEmpty {
                try await Self.sendFileAcrossChannels(
                    fileURL: actualURL, path: relativePath, size: size, pool: dataPool, onProgress: onProgress
                )
            } else {
                try await sendFileSingleChannel(fileURL: actualURL, size: size, onProgress: onProgress)
            }
        } catch {
            transferError = error
        }

        try await network.sendFrame(Frame(type: .fileEnd, payload: Data()))
        if let transferError {
            throw RecoverableFileError(underlying: transferError)
        }
    }

    /// The original single-connection double-buffered path — used when no data pool is
    /// available (ad-hoc Finder shares, or a peer that hasn't finished pairing its pool).
    private func sendFileSingleChannel(fileURL: URL, size: UInt64, onProgress: (@MainActor (UInt64) -> Void)?) async throws {
        guard let handle = FileHandle(forReadingAtPath: fileURL.path) else {
            throw MigrationError.cannotReadFile
        }
        defer { try? handle.close() }

        let box = FileHandleBox(handle)
        var sent: UInt64 = 0
        var nextChunk = try await Task.detached { try box.read() }.value
        while let chunk = nextChunk, !chunk.isEmpty {
            async let prefetch = Task.detached { try box.read() }.value
            try await network.sendFrame(Frame(type: .fileData, payload: chunk))
            sent += UInt64(chunk.count)
            onProgress?(sent)
            nextChunk = try await prefetch
        }
    }

    /// Splits `fileURL` into up to `pool.channels.count` contiguous parts and streams
    /// them concurrently, one part per TCP connection — the actual "4 parallel ports,
    /// torrent-style" transfer.
    private static func sendFileAcrossChannels(
        fileURL: URL, path: String, size: UInt64, pool: DataChannelPool, onProgress: (@MainActor (UInt64) -> Void)?
    ) async throws {
        let parts = TransferPartitioning.parts(totalSize: size, channelCount: pool.channels.count)
        guard !parts.isEmpty else { return }
        let counter = ProgressCounter()
        let sink = onProgress.map { ProgressSink($0) }

        try await withThrowingTaskGroup(of: Void.self) { group in
            for (index, part) in parts.enumerated() {
                let channel = pool.channels[index]
                group.addTask {
                    try await sendFilePart(
                        fileURL: fileURL, path: path, offset: part.offset, length: part.length,
                        channel: channel, counter: counter, sink: sink
                    )
                }
            }
            try await group.waitForAll()
        }
    }

    private static func sendFilePart(
        fileURL: URL, path: String, offset: UInt64, length: UInt64, channel: TransferService,
        counter: ProgressCounter, sink: ProgressSink?
    ) async throws {
        guard length > 0 else { return }
        guard let handle = FileHandle(forReadingAtPath: fileURL.path) else {
            throw MigrationError.cannotReadFile
        }
        defer { try? handle.close() }
        try handle.seek(toOffset: offset)

        var remaining = length
        while remaining > 0 {
            let toRead = Int(min(UInt64(TransferConstants.chunkSize), remaining))
            guard let chunk = try handle.read(upToCount: toRead), !chunk.isEmpty else { break }
            let chunkOffset = offset + (length - remaining)
            let payload = DataChunkFraming.encode(path: path, offset: chunkOffset, data: chunk)
            try await channel.sendRawFrame(Frame(type: .dataChunk, payload: payload))
            remaining -= UInt64(chunk.count)
            let total = await counter.add(UInt64(chunk.count))
            sink?.send(total)
        }
    }

    /// Downloads `begin.size` bytes into a fresh, pre-sized file at `tempURL`, either
    /// across the parallel data pool or (if unavailable) the legacy single control-
    /// channel stream. Shared by `receiveFile` and `receiveAppBundleTar`.
    private func downloadFileBytes(
        begin: FileBeginMessage, into tempURL: URL, dataPool: DataChannelPool?, onProgress: (@MainActor (UInt64) -> Void)?
    ) async throws {
        FileManager.default.createFile(atPath: tempURL.path, contents: nil)
        guard let handle = FileHandle(forWritingAtPath: tempURL.path) else {
            throw MigrationError.cannotWriteFile
        }
        defer { try? handle.close() }
        try? handle.truncate(atOffset: begin.size)
        let box = FileHandleBox(handle)

        if let dataPool, !dataPool.channels.isEmpty {
            let parts = TransferPartitioning.parts(totalSize: begin.size, channelCount: dataPool.channels.count)
            guard !parts.isEmpty else { return }
            let counter = ProgressCounter()
            let sink = onProgress.map { ProgressSink($0) }
            var partsError: Error?
            do {
                try await withThrowingTaskGroup(of: Void.self) { group in
                    for (index, part) in parts.enumerated() {
                        let channel = dataPool.channels[index]
                        group.addTask {
                            try await Self.receiveFilePart(
                                expectedPath: begin.path, length: part.length, channel: channel, box: box,
                                counter: counter, sink: sink
                            )
                        }
                    }
                    try await group.waitForAll()
                }
            } catch {
                // Deliberately not rethrown here: the sender sends the trailing fileEnd
                // marker below UNCONDITIONALLY (see `sendFile`), even when a data
                // channel failed on its end too — if we bail out before draining it,
                // that frame is left sitting in the control stream and the very next
                // `receiveTree` read desyncs onto it, turning ONE dead data channel
                // into `unexpectedMessage` for the entire rest of the transfer.
                partsError = error
            }
            // The sender always sends a trailing fileEnd on the CONTROL channel (parts
            // travel on the data pool, but that marker doesn't) — consume it so the
            // control stream stays aligned for whatever frame comes next, regardless of
            // whether the parts above actually succeeded.
            let trailing = try await network.receiveFrame()
            guard trailing.type == .fileEnd else { throw HandshakeError.unexpectedMessage }
            if let partsError { throw partsError }
            return
        }

        var received: UInt64 = 0
        var reachedEnd = false
        var writeError: Error?
        var pendingWrite: Task<Void, Error>?
        while !reachedEnd {
            let frame = try await network.receiveFrame()
            switch frame.type {
            case .fileData:
                do { try await pendingWrite?.value } catch { writeError = writeError ?? error }
                let payload = frame.payload
                pendingWrite = Task.detached { try box.write(payload) }
                received += UInt64(payload.count)
                onProgress?(received)
            case .fileEnd:
                do { try await pendingWrite?.value } catch { writeError = writeError ?? error }
                reachedEnd = true
            default:
                try? await pendingWrite?.value
                throw HandshakeError.unexpectedMessage
            }
        }
        if let writeError { throw writeError }
        guard received == begin.size else { throw MigrationError.protocolError }
    }

    private static func receiveFilePart(
        expectedPath: String, length: UInt64, channel: TransferService, box: FileHandleBox,
        counter: ProgressCounter, sink: ProgressSink?
    ) async throws {
        guard length > 0 else { return }
        var received: UInt64 = 0
        while received < length {
            let frame = try await channel.receiveRawFrame()
            guard frame.type == .dataChunk else { throw HandshakeError.unexpectedMessage }
            let (path, offset, data) = try DataChunkFraming.decode(frame.payload)
            guard path == expectedPath else { throw MigrationError.protocolError }
            try box.write(at: offset, data: data)
            received += UInt64(data.count)
            let total = await counter.add(UInt64(data.count))
            sink?.send(total)
        }
    }

    /// Downloads a `.app.tar` into a scratch temp folder, extracts it there, moves the
    /// resulting bundle into place, then deletes every trace of the temp folder — the
    /// bundle is only ever visible at its real destination once fully intact.
    private func receiveAppBundleTar(
        begin: FileBeginMessage, destinationRoot: URL, conflictPolicy: ConflictPolicy, dataPool: DataChannelPool? = nil,
        onProgress: (@MainActor (UInt64) -> Void)? = nil
    ) async throws {
        let tempDir = FileManager.default.temporaryDirectory.appendingPathComponent("QuickShareIncoming", isDirectory: true)
        try? FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        let tarURL = tempDir.appendingPathComponent("\(UUID().uuidString).tar")
        let extractDir = tempDir.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer {
            try? FileManager.default.removeItem(at: tarURL)
            try? FileManager.default.removeItem(at: extractDir)
        }

        do {
            try await downloadFileBytes(begin: begin, into: tarURL, dataPool: dataPool, onProgress: onProgress)
        } catch {
            throw RecoverableFileError(underlying: error)
        }

        do {
            let extractedApp = try await Task.detached(priority: .userInitiated) {
                try AppBundleArchiver.extractTar(at: tarURL, into: extractDir)
            }.value

            // "Applications/Foo.app.tar" -> "Applications/Foo.app"
            let appRelativePath = String(begin.path.dropLast(4))
            let (base, remainder) = DestinationResolver.resolveRoot(relativePath: appRelativePath, homeDirectory: destinationRoot)
            let finalDestination = try PathSanitizer.resolve(relativePath: remainder, root: base)
            try FileManager.default.createDirectory(
                at: finalDestination.deletingLastPathComponent(), withIntermediateDirectories: true
            )

            if conflictPolicy == .skip, FileManager.default.fileExists(atPath: finalDestination.path) {
                return
            }
            if FileManager.default.fileExists(atPath: finalDestination.path) {
                _ = try FileManager.default.replaceItemAt(finalDestination, withItemAt: extractedApp)
            } else {
                try FileManager.default.moveItem(at: extractedApp, to: finalDestination)
            }
        } catch {
            throw RecoverableFileError(underlying: error)
        }
    }

    /// Call after receiving a `.fileBegin` frame; downloads (via the data pool when
    /// available) and finalizes the destination file.
    func receiveFile(
        begin: FileBeginMessage,
        destinationRoot: URL,
        conflictPolicy: ConflictPolicy = .replace,
        dataPool: DataChannelPool? = nil,
        onProgress: (@MainActor (UInt64) -> Void)? = nil
    ) async throws -> URL {
        let (base, remainder) = DestinationResolver.resolveRoot(relativePath: begin.path, homeDirectory: destinationRoot)
        let destination = try PathSanitizer.resolve(relativePath: remainder, root: base)
        let partial = destination.appendingPathExtension("quickshare-partial")

        try FileManager.default.createDirectory(
            at: partial.deletingLastPathComponent(),
            withIntermediateDirectories: true
        )

        do {
            try await downloadFileBytes(begin: begin, into: partial, dataPool: dataPool, onProgress: onProgress)
        } catch {
            try? FileManager.default.removeItem(at: partial)
            throw RecoverableFileError(underlying: error)
        }

        let destinationExists = FileManager.default.fileExists(atPath: destination.path)
        if destinationExists, conflictPolicy == .skip {
            try? FileManager.default.removeItem(at: partial)
            return destination
        }

        do {
            if destinationExists {
                // The atomic, Apple-recommended way to overwrite an existing file —
                // handles permissions/attribute edge cases far more reliably than a
                // manual removeItem+moveItem, which is what used to abort the whole
                // migration the moment any single destination file couldn't be deleted
                // first (e.g. still open, Spotlight/AV holding a transient lock).
                _ = try FileManager.default.replaceItemAt(destination, withItemAt: partial)
            } else {
                try FileManager.default.moveItem(at: partial, to: destination)
            }
        } catch {
            try? FileManager.default.removeItem(at: partial)
            throw RecoverableFileError(underlying: error)
        }

        var attributes: [FileAttributeKey: Any] = [:]
        if let modifiedAt = begin.modifiedAt { attributes[.modificationDate] = modifiedAt }
        if let permissions = begin.permissions { attributes[.posixPermissions] = NSNumber(value: permissions) }
        if !attributes.isEmpty {
            try? FileManager.default.setAttributes(attributes, ofItemAtPath: destination.path)
        }

        return destination
    }

    private var architecture: String {
        #if arch(arm64)
        return "arm64"
        #else
        return "x86_64"
        #endif
    }
}
