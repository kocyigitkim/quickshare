import SwiftUI

struct TrayPopupView: View {
    @ObservedObject private var connectionManager = ConnectionManager.shared
    @Environment(\.openWindow) private var openWindow

    var body: some View {
        VStack(spacing: 0) {
            header

            Divider()

            if connectionManager.connections.isEmpty {
                emptyState
            } else {
                ScrollView {
                    VStack(spacing: 8) {
                        ForEach(connectionManager.connections) { connection in
                            PeerConnectionRow(connection: connection) {
                                openWindow(id: "peerTransfer", value: connection.id)
                                NSApp.activate(ignoringOtherApps: true)
                            }
                        }
                    }
                    .padding(12)
                }
                .frame(maxHeight: 320)
            }

            Divider()

            footer
        }
        .frame(width: 300)
        .onReceive(NotificationCenter.default.publisher(for: .quickShareIncomingManifest)) { notification in
            guard let peerId = notification.object as? UUID else { return }
            openWindow(id: "peerTransfer", value: peerId)
            NSApp.activate(ignoringOtherApps: true)
        }
    }

    private var header: some View {
        HStack(spacing: 8) {
            Image(systemName: "arrow.left.arrow.right.circle.fill")
                .font(.title2)
                .foregroundStyle(.tint)
            Text("QuickShare")
                .font(.headline)
            Spacer()
        }
        .padding(12)
    }

    private var emptyState: some View {
        VStack(spacing: 6) {
            Image(systemName: "wifi.slash")
                .font(.title)
                .foregroundStyle(.secondary)
            Text("Henüz aktif bağlantı yok")
                .font(.subheadline)
                .foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity)
        .padding(24)
    }

    private var footer: some View {
        VStack(spacing: 8) {
            Button {
                openWindow(id: "main")
                NSApp.activate(ignoringOtherApps: true)
            } label: {
                Label("Yeni Bağlantı Kur", systemImage: "plus.circle")
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)

            Button("Çıkış") {
                NSApplication.shared.terminate(nil)
            }
            .buttonStyle(.plain)
            .foregroundStyle(.secondary)
        }
        .padding(12)
    }
}

private struct PeerConnectionRow: View {
    @ObservedObject var connection: PeerConnection
    let onOpen: () -> Void

    var body: some View {
        Button(action: onOpen) {
            VStack(alignment: .leading, spacing: 4) {
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 4) {
                            if connection.incomingManifest != nil {
                                Circle().fill(.red).frame(width: 6, height: 6)
                            }
                            Text(connection.peerName)
                                .font(.subheadline.weight(.medium))
                        }
                        Text(connection.peerHost)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                    statusLabel
                }

                if connection.incomingManifest != nil {
                    Text("Yeni aktarım isteği — tıklayın")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.red)
                }

                if let progress = progressValue {
                    ProgressView(value: progress)
                        .progressViewStyle(.linear)
                }
            }
            .padding(8)
            .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 8))
        }
        .buttonStyle(.plain)
    }

    private var progressValue: Double? {
        switch connection.state {
        case .sending(let progress), .receiving(let progress):
            return progress.fraction
        default:
            return nil
        }
    }

    private var statusLabel: some View {
        HStack(spacing: 4) {
            Image(systemName: statusIcon)
                .foregroundStyle(statusColor)
            Text(statusText)
                .font(.caption)
                .foregroundStyle(statusColor)
        }
    }

    private var statusText: String {
        switch connection.state {
        case .connecting: return "Bağlanıyor…"
        case .idle: return "Boşta"
        case .sending: return "Gönderiliyor"
        case .receiving: return "Alınıyor"
        case .failed: return "Başarısız"
        case .closed: return "Kapandı"
        }
    }

    private var statusIcon: String {
        switch connection.state {
        case .connecting: return "arrow.triangle.2.circlepath"
        case .idle: return "circle"
        case .sending: return "arrow.up.circle"
        case .receiving: return "arrow.down.circle"
        case .failed: return "exclamationmark.triangle"
        case .closed: return "xmark.circle"
        }
    }

    private var statusColor: Color {
        switch connection.state {
        case .connecting: return .orange
        case .idle: return .secondary
        case .sending, .receiving: return .accentColor
        case .failed: return .red
        case .closed: return .secondary
        }
    }
}
