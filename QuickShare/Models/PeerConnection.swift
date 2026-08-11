import Foundation

extension Notification.Name {
    /// Posted with the `PeerConnection.id` as `object` whenever a manifest arrives
    /// unsolicited — the tray view listens for this to pop the transfer window forward
    /// even if the user isn't already looking at it.
    static let quickShareIncomingManifest = Notification.Name("quickShareIncomingManifest")
}

enum PeerConnectionState: Equatable {
    case connecting
    case idle
    case sending(TransferProgress)
    case receiving(TransferProgress)
    case failed(String)
    case closed
}

/// One paired Mac: two independent TCP sockets (outbound = we dial/send, inbound = peer
/// dials us/we receive), so either side can push a transfer at any time without
/// re-running the handshake. Identity is stable for the lifetime of the pairing.
@MainActor
final class PeerConnection: ObservableObject, Identifiable {
    /// Equals the paired `TrustedPeer.id` once trust is established, so this same
    /// identity is what `ConnectionManager` dedupes on and what per-peer transfer
    /// windows key off of — it stays stable across reconnects and IP changes.
    let id: UUID
    let peerName: String
    let peerHost: String

    @Published var state: PeerConnectionState = .connecting
    @Published var lastActivity: Date = .distantPast
    /// Set the moment a manifest arrives unsolicited on `inbound` (the peer started a
    /// new transfer on an already-trusted connection). The UI watches this to pop up an
    /// accept/reject prompt — no PIN, no re-running the wizard, just "new transfer from
    /// X, accept?".
    @Published var incomingManifest: MigrationManifest?
    @Published var lastCompletedSummary: TransferSummary?

    let outbound: TransferService
    let inbound: TransferService
    /// 4 parallel TCP connections (control port +1…+4) that carry every file's actual
    /// bytes — the control sockets above only ever carry metadata. `nil` until pairing
    /// finishes establishing them, or if establishment failed (falls back to the
    /// legacy single-channel path inside `TransferService`).
    var dataPool: DataChannelPool?
    private var manifestListenerTask: Task<Void, Never>?
    /// True from the moment a manifest is accepted until `receiveTree` returns — keeps the
    /// manifest listener loop off `inbound` while a transfer actually owns that socket, since
    /// clearing `incomingManifest` alone (the accept/reject decision) isn't enough to stop it
    /// from racing `receiveTree`'s reads.
    private var isReceivingTransfer = false
    /// Guards `outbound` the same way `isReceivingTransfer` guards `inbound` — without it,
    /// two overlapping `sendFiles` calls (e.g. a double-click or drag-drop racing a button)
    /// would interleave frames on the same socket and the peer would see `unexpectedMessage`.
    private var isSendingTransfer = false

    init(
        id: UUID = UUID(), peerName: String, peerHost: String,
        outbound: TransferService, inbound: TransferService, dataPool: DataChannelPool? = nil
    ) {
        self.dataPool = dataPool
        self.id = id
        self.peerName = peerName
        self.peerHost = peerHost
        self.outbound = outbound
        self.inbound = inbound
    }

    func close() {
        manifestListenerTask?.cancel()
        outbound.close()
        inbound.close()
        dataPool?.close()
        state = .closed
    }

    /// Starts (once) a background loop that waits for the peer to push a manifest at any
    /// time — this is what makes "just click the connection and it works" possible
    /// instead of requiring the receiving side to manually re-enter Receive mode.
    func beginListeningForManifests() {
        guard manifestListenerTask == nil else { return }
        manifestListenerTask = Task { [weak self] in
            while let self, !Task.isCancelled {
                guard let manifest = try? await self.inbound.receiveManifest() else {
                    // Socket closed/errored — nothing more to listen for.
                    return
                }
                self.incomingManifest = manifest
                NotificationCenter.default.post(name: .quickShareIncomingManifest, object: self.id)
                // Wait for the UI to resolve this one (accept/reject) before listening
                // for the next, so two manifests can't race on the same inbound socket.
                while (self.incomingManifest != nil || self.isReceivingTransfer), !Task.isCancelled {
                    try? await Task.sleep(nanoseconds: 200_000_000)
                }
            }
        }
    }

    func acceptIncomingTransfer(
        destinationRoot: URL, conflictPolicy: ConflictPolicy, sessionStore: SenderSessionRecord? = nil
    ) async {
        guard let manifest = incomingManifest else { return }
        incomingManifest = nil
        isReceivingTransfer = true
        defer { isReceivingTransfer = false }

        let completed = SessionStore.completedPaths(for: manifest.sessionId)
        guard (try? await inbound.sendResumeInfo(completedPaths: completed)) != nil else {
            state = .failed("Bağlantı koptu.")
            return
        }

        var progress = TransferProgress(totalBytes: manifest.totalBytes, totalFiles: manifest.totalFiles)
        state = .receiving(progress)
        let sizeByPath = Dictionary(uniqueKeysWithValues: manifest.items.map { ($0.relativePath, $0.size) })
        var baseBytes: UInt64 = 0
        let startedAt = Date()
        var failure: Error?

        do {
            try await inbound.receiveTree(
                destinationRoot: destinationRoot,
                conflictPolicy: conflictPolicy,
                session: (id: manifest.sessionId, sourceHost: manifest.sourceHost, totalBytes: manifest.totalBytes),
                dataPool: dataPool,
                onFileProgress: { [weak self] relativePath, received in
                    progress.transferredBytes = baseBytes + received
                    progress.currentFile = relativePath
                    let elapsed = max(Date().timeIntervalSince(startedAt), 0.001)
                    progress.bytesPerSecond = Double(progress.transferredBytes) / elapsed
                    self?.state = .receiving(progress)
                },
                onFileComplete: { [weak self] relativePath in
                    baseBytes += sizeByPath[relativePath] ?? 0
                    progress.transferredFiles += 1
                    progress.transferredBytes = baseBytes
                    self?.state = .receiving(progress)
                },
                onFileFailed: { [weak self] relativePath, _ in
                    baseBytes += sizeByPath[relativePath] ?? 0
                    progress.failedFiles.append(relativePath)
                    progress.transferredBytes = baseBytes
                    self?.state = .receiving(progress)
                }
            )
        } catch {
            failure = error
        }

        lastCompletedSummary = TransferSummary(
            transferredBytes: progress.transferredBytes, transferredFiles: progress.transferredFiles,
            failedFiles: progress.failedFiles, duration: Date().timeIntervalSince(startedAt),
            failed: failure != nil, errorMessage: failure?.localizedDescription
        )
        state = failure != nil ? .failed(failure!.localizedDescription) : .idle
    }

    func rejectIncomingTransfer() {
        incomingManifest = nil
    }

    /// Ad-hoc push over an already-paired connection — no wizard, no PIN.
    func sendFiles(items: [MigrationItem], sourceOverrides: [String: URL]) async {
        guard !isSendingTransfer else { return }
        isSendingTransfer = true
        defer { isSendingTransfer = false }

        let manifest = MigrationManifest(
            sessionId: UUID(),
            sourceHost: Host.current().localizedName ?? "Mac",
            users: [],
            items: items,
            totalBytes: items.reduce(0) { $0 + $1.size },
            totalFiles: UInt64(items.filter { $0.type == .file }.count)
        )

        guard (try? await outbound.sendManifest(manifest)) != nil,
              let completedPaths = try? await outbound.awaitResumeInfo()
        else {
            state = .failed("Bağlantı koptu veya karşı taraf reddetti.")
            return
        }

        let pendingItems = items.filter { $0.type != .file || !completedPaths.contains($0.relativePath) }
        var progress = TransferProgress(totalBytes: manifest.totalBytes, totalFiles: manifest.totalFiles)
        state = .sending(progress)
        var baseBytes: UInt64 = 0
        let startedAt = Date()
        var failure: Error?

        do {
            try await outbound.sendTree(
                items: pendingItems, sourceOverrides: sourceOverrides, dataPool: dataPool,
                onFileProgress: { [weak self] item, sent in
                    progress.transferredBytes = baseBytes + sent
                    progress.currentFile = item.relativePath
                    let elapsed = max(Date().timeIntervalSince(startedAt), 0.001)
                    progress.bytesPerSecond = Double(progress.transferredBytes) / elapsed
                    self?.state = .sending(progress)
                },
                onFileComplete: { [weak self] item in
                    baseBytes += item.size
                    progress.transferredFiles += 1
                    progress.transferredBytes = baseBytes
                    self?.state = .sending(progress)
                },
                onFileFailed: { [weak self] item, _ in
                    baseBytes += item.size
                    progress.failedFiles.append(item.relativePath)
                    progress.transferredBytes = baseBytes
                    self?.state = .sending(progress)
                }
            )
        } catch {
            failure = error
        }

        lastCompletedSummary = TransferSummary(
            transferredBytes: progress.transferredBytes, transferredFiles: progress.transferredFiles,
            failedFiles: progress.failedFiles, duration: Date().timeIntervalSince(startedAt),
            failed: failure != nil, errorMessage: failure?.localizedDescription
        )
        state = failure != nil ? .failed(failure!.localizedDescription) : .idle
    }
}
