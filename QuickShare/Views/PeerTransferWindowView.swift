import SwiftUI
import AppKit

struct PeerTransferWindowView: View {
    @ObservedObject var connection: PeerConnection

    var body: some View {
        VStack(spacing: 20) {
            header

            Spacer(minLength: 0)

            if let manifest = connection.incomingManifest {
                incomingManifestCard(manifest)
            } else {
                content
            }

            Spacer(minLength: 0)
        }
        .padding(32)
        .frame(minWidth: 420, minHeight: 360)
        .navigationTitle(connection.peerName)
    }

    private var header: some View {
        VStack(spacing: 4) {
            Text(connection.peerName).font(.largeTitle.bold())
            Text(connection.peerHost).foregroundStyle(.secondary)
        }
    }

    private func incomingManifestCard(_ manifest: MigrationManifest) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Label("Yeni Aktarım İsteği", systemImage: "tray.and.arrow.down.fill")
                .font(.title2.bold())
            LabeledContent("Dosya Sayısı", value: manifest.totalFiles.formatted())
            LabeledContent("Toplam Veri", value: ByteCountFormatter.string(fromByteCount: Int64(manifest.totalBytes), countStyle: .file))

            HStack {
                Button("Reddet", role: .destructive) {
                    connection.rejectIncomingTransfer()
                }
                Spacer()
                Button("Kabul Et") {
                    Task {
                        await connection.acceptIncomingTransfer(
                            destinationRoot: FileManager.default.homeDirectoryForCurrentUser,
                            conflictPolicy: .replace
                        )
                    }
                }
                .buttonStyle(.borderedProminent)
            }
        }
        .padding()
        .background(.background)
        .clipShape(RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(Color(nsColor: .separatorColor), lineWidth: 1))
    }

    @ViewBuilder
    private var content: some View {
        switch connection.state {
        case .connecting:
            VStack(spacing: 12) {
                ProgressView()
                Text("Bağlanıyor…").foregroundStyle(.secondary)
            }

        case .idle:
            VStack(spacing: 16) {
                if let summary = connection.lastCompletedSummary {
                    VStack(spacing: 6) {
                        Label(summary.failed ? "Son aktarım başarısız" : "Son aktarım tamamlandı", systemImage: summary.failed ? "xmark.circle" : "checkmark.circle")
                        Text("\(summary.transferredFiles) dosya, \(ByteCountFormatter.string(fromByteCount: Int64(summary.transferredBytes), countStyle: .file))")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
                Text("Bağlantı hazır").foregroundStyle(.secondary)
                Button("Dosya Gönder") {
                    pickAndSendFiles()
                }
                .buttonStyle(.borderedProminent)
            }

        case .sending(let progress):
            VStack(spacing: 20) {
                TransferProgressCard(progress: progress)
                Button("Aktarımı İptal Et", role: .destructive) {
                    connection.outbound.close()
                }
                .buttonStyle(.bordered)
            }

        case .receiving(let progress):
            VStack(spacing: 20) {
                TransferProgressCard(progress: progress)
                Button("Aktarımı İptal Et", role: .destructive) {
                    connection.inbound.close()
                }
                .buttonStyle(.bordered)
            }

        case .failed(let reason):
            VStack(spacing: 12) {
                Image(systemName: "exclamationmark.triangle.fill")
                    .font(.system(size: 36))
                    .foregroundStyle(.red)
                Text("Aktarım Başarısız").font(.headline)
                Text(reason).foregroundStyle(.secondary).multilineTextAlignment(.center)
            }

        case .closed:
            VStack(spacing: 12) {
                Text("Bağlantı kapatıldı").foregroundStyle(.secondary)
                Button("Pencereyi Kapat") {
                    NSApplication.shared.keyWindow?.close()
                }
                .buttonStyle(.bordered)
            }
        }
    }

    private func pickAndSendFiles() {
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = true
        panel.allowsMultipleSelection = true
        panel.prompt = "Gönder"
        panel.message = "\(connection.peerName) cihazına göndermek için dosya veya klasör seç"

        guard panel.runModal() == .OK, !panel.urls.isEmpty else { return }

        let (items, overrides) = FinderShareHandler.buildShareItems(from: panel.urls)
        guard !items.isEmpty else { return }

        Task {
            await connection.sendFiles(items: items, sourceOverrides: overrides)
        }
    }
}

struct PeerTransferWindowContainer: View {
    let peerId: UUID?
    @ObservedObject private var connectionManager = ConnectionManager.shared

    var body: some View {
        if let peerId, let connection = connectionManager.connection(for: peerId) {
            PeerTransferWindowView(connection: connection)
        } else {
            VStack(spacing: 12) {
                Image(systemName: "questionmark.circle")
                    .font(.system(size: 36))
                    .foregroundStyle(.secondary)
                Text("Bağlantı bulunamadı").foregroundStyle(.secondary)
            }
            .padding(32)
            .frame(minWidth: 420, minHeight: 360)
            .navigationTitle("QuickShare")
        }
    }
}
