import SwiftUI

struct TransferView: View {
    @Binding var path: [Screen]
    @EnvironmentObject private var appState: AppState
    @State private var startedAt: Date = .distantPast

    var body: some View {
        VStack(spacing: 20) {
            VStack(spacing: 4) {
                Text("Aktarım Devam Ediyor").font(.largeTitle.bold())
                Text("Veriler yüksek hızda taşınıyor").foregroundStyle(.secondary)
            }

            VStack(spacing: 12) {
                Text(percentageText).font(.system(size: 44, weight: .bold))
                ProgressView(value: appState.progress.fraction)
                Text(byteCountText).foregroundStyle(.secondary)
            }
            .padding()
            .frame(maxWidth: .infinity)
            .background(.background)
            .clipShape(RoundedRectangle(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).stroke(Color(nsColor: .separatorColor), lineWidth: 1))

            HStack(spacing: 24) {
                statTile("Hız", speedText)
                statTile("Dosyalar", "\(appState.progress.transferredFiles)/\(appState.progress.totalFiles)")
                statTile("Kalan Süre", etaText)
                if !appState.progress.failedFiles.isEmpty {
                    statTile("Başarısız", "\(appState.progress.failedFiles.count)")
                }
            }

            if !appState.progress.currentFile.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Şu An Aktarılan").font(.headline)
                    Text(appState.progress.currentFile).foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }

            if appState.isBusy {
                StatusBanner(text: appState.statusText)
            }

            Spacer()

            Button("Aktarımı İptal Et", role: .destructive) {
                appState.cancelTransfer()
            }
            .buttonStyle(.bordered)
        }
        .padding(32)
        .navigationTitle("Aktarım")
        .task {
            startedAt = Date()
            run()
        }
    }

    private func run() {
        appState.activeTransferTask = Task { @MainActor in
            let throttler = ProgressThrottler()
            var baseBytes: UInt64 = 0
            var failure: Error?

            @MainActor
            func updateProgress(currentFile: String, sentInFile: UInt64) {
                appState.progress.transferredBytes = baseBytes + sentInFile
                guard throttler.shouldFire() else { return }
                let elapsed = max(Date().timeIntervalSince(startedAt), 0.001)
                appState.progress.currentFile = currentFile
                appState.progress.bytesPerSecond = Double(appState.progress.transferredBytes) / elapsed
            }

            do {
                if appState.mode == .send, appState.selectedUser != nil, let manifest = appState.manifest {
                    appState.progress = TransferProgress(totalBytes: manifest.totalBytes, totalFiles: manifest.totalFiles)
                    appState.activePeerConnection?.state = .sending(appState.progress)
                    try await appState.transferService.sendTree(
                        items: appState.pendingItems,
                        sourceOverrides: appState.pendingSourceOverrides,
                        dataPool: appState.activePeerConnection?.dataPool,
                        onFileProgress: { item, sent in
                            updateProgress(currentFile: item.relativePath, sentInFile: sent)
                        },
                        onFileComplete: { item in
                            baseBytes += item.size
                            appState.progress.transferredFiles += 1
                            appState.progress.transferredBytes = baseBytes
                            appState.activePeerConnection?.state = .sending(appState.progress)
                        },
                        onFileFailed: { item, error in
                            baseBytes += item.size
                            appState.progress.failedFiles.append(item.relativePath)
                            appState.progress.transferredBytes = baseBytes
                        }
                    )
                    SenderSessionStore.clear(sessionId: manifest.sessionId)
                    appState.activePeerConnection?.state = .idle
                } else if appState.mode == .receive, let manifest = appState.manifest {
                    appState.progress = TransferProgress(totalBytes: manifest.totalBytes, totalFiles: manifest.totalFiles)
                    appState.activePeerConnection?.state = .receiving(appState.progress)
                    let sizeByPath = Dictionary(uniqueKeysWithValues: manifest.items.map { ($0.relativePath, $0.size) })
                    try await appState.transferService.receiveTree(
                        destinationRoot: FileManager.default.homeDirectoryForCurrentUser,
                        conflictPolicy: appState.conflictPolicy,
                        session: (id: manifest.sessionId, sourceHost: manifest.sourceHost, totalBytes: manifest.totalBytes),
                        dataPool: appState.activePeerConnection?.dataPool,
                        onFileProgress: { relativePath, received in
                            updateProgress(currentFile: relativePath, sentInFile: received)
                        },
                        onFileComplete: { relativePath in
                            baseBytes += sizeByPath[relativePath] ?? 0
                            appState.progress.transferredFiles += 1
                            appState.progress.transferredBytes = baseBytes
                            appState.activePeerConnection?.state = .receiving(appState.progress)
                        },
                        onFileFailed: { relativePath, error in
                            baseBytes += sizeByPath[relativePath] ?? 0
                            appState.progress.failedFiles.append(relativePath)
                            appState.progress.transferredBytes = baseBytes
                        }
                    )
                    appState.activePeerConnection?.state = .idle

                    // Sender may keep the connection open and send another manifest —
                    // wait for that before declaring the session finished. Cancelling
                    // (button or app-level) closes the socket, which unblocks this.
                    appState.setStatus("Sonraki aktarım bekleniyor…")
                    let nextManifest = try? await appState.transferService.receiveManifest()
                    appState.clearStatus()
                    if let nextManifest {
                        appState.manifest = nextManifest
                        appState.progress = TransferProgress()
                        path.removeLast()
                        return
                    }
                } else {
                    // Neither branch's preconditions held (e.g. `mode`/`manifest` unset) —
                    // must be surfaced as a failure, never silently reported as success.
                    throw MigrationError.protocolError
                }
            } catch {
                failure = error
                appState.activePeerConnection?.state = .failed(error.localizedDescription)
            }

            appState.cleanUpPendingTempFiles()

            let duration = Date().timeIntervalSince(startedAt)
            appState.completionSummary = TransferSummary(
                transferredBytes: appState.progress.transferredBytes,
                transferredFiles: appState.progress.transferredFiles,
                failedFiles: appState.progress.failedFiles,
                duration: duration,
                failed: failure != nil,
                errorMessage: failure?.localizedDescription
            )
            path.append(.complete)
        }
    }

    private var percentageText: String {
        "\(Int(appState.progress.fraction * 100))%"
    }

    private var byteCountText: String {
        let formatter = ByteCountFormatter()
        formatter.countStyle = .file
        return "\(formatter.string(fromByteCount: Int64(appState.progress.transferredBytes))) / \(formatter.string(fromByteCount: Int64(appState.progress.totalBytes)))"
    }

    private var speedText: String {
        ByteCountFormatter.string(fromByteCount: Int64(appState.progress.bytesPerSecond), countStyle: .file) + "/sn"
    }

    private var etaText: String {
        guard let eta = appState.progress.etaSeconds else { return "-" }
        let minutes = Int(eta / 60)
        return minutes > 0 ? "\(minutes) dk" : "<1 dk"
    }

    private func statTile(_ title: String, _ value: String) -> some View {
        VStack {
            Text(value).font(.headline)
            Text(title).font(.caption).foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity)
    }
}
