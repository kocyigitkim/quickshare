import SwiftUI

struct ShareTargetPickerView: View {
    let onFinish: () -> Void

    @EnvironmentObject private var connectionManager: ConnectionManager
    @EnvironmentObject private var pendingShare: PendingShareStore
    @Environment(\.openWindow) private var openWindow

    @State private var selectedConnectionID: PeerConnection.ID?
    @State private var isSending = false
    @State private var errorMessage: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            header

            Divider()

            if connectionManager.connections.isEmpty {
                noConnectionsState
            } else {
                connectionList
            }

            if let errorMessage {
                Text(errorMessage)
                    .font(.subheadline)
                    .foregroundStyle(.red)
            }

            Spacer(minLength: 0)

            footer
        }
        .padding(20)
        .frame(width: 420, height: 480)
        .onAppear {
            if selectedConnectionID == nil {
                selectedConnectionID = connectionManager.connections.first { $0.state == .idle }?.id
            }
        }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("QuickShare ile Paylaş")
                .font(.headline)
            Text(summaryText)
                .font(.subheadline)
                .foregroundStyle(.secondary)
        }
    }

    private var summaryText: String {
        let names = pendingShare.topLevelNames
        let count = names.count
        guard count > 0 else { return "Paylaşılacak öğe yok" }
        let label = names.count == 1 ? names[0] : "\(count) öğe"
        return "\(label) • \(ByteCountFormatter.string(fromByteCount: Int64(pendingShare.totalBytes), countStyle: .file))"
    }

    private var noConnectionsState: some View {
        VStack(spacing: 10) {
            Image(systemName: "wifi.slash")
                .font(.title)
                .foregroundStyle(.secondary)
            Text("Aktif bağlantı yok")
                .font(.subheadline)
                .foregroundStyle(.secondary)
            Button {
                openWindow(id: "main")
                NSApp.activate(ignoringOtherApps: true)
                onFinish()
            } label: {
                Label("Yeni Bağlantı Kur", systemImage: "plus.circle")
            }
            .buttonStyle(.borderedProminent)
        }
        .frame(maxWidth: .infinity)
        .padding(24)
    }

    private var connectionList: some View {
        ScrollView {
            VStack(spacing: 8) {
                ForEach(connectionManager.connections) { connection in
                    ConnectionRow(
                        connection: connection,
                        isSelected: connection.id == selectedConnectionID
                    ) {
                        selectedConnectionID = connection.id
                    }
                }
            }
        }
    }

    private var footer: some View {
        HStack {
            Button("Vazgeç") {
                onFinish()
            }
            .buttonStyle(.plain)

            Spacer()

            Button {
                send()
            } label: {
                if isSending {
                    ProgressView()
                        .controlSize(.small)
                } else {
                    Text("Gönder")
                }
            }
            .buttonStyle(.borderedProminent)
            .disabled(selectedConnection == nil || isSending || pendingShare.isEmpty)
        }
    }

    private var selectedConnection: PeerConnection? {
        guard let selectedConnectionID else { return nil }
        return connectionManager.connection(for: selectedConnectionID)
    }

    private func send() {
        guard let connection = selectedConnection else { return }
        let items = pendingShare.items
        let overrides = pendingShare.sourceOverrides
        isSending = true
        errorMessage = nil

        Task {
            do {
                try await connection.outbound.sendAdHocFiles(items: items, sourceOverrides: overrides)
                isSending = false
                onFinish()
            } catch {
                isSending = false
                errorMessage = error.localizedDescription
            }
        }
    }
}

private struct ConnectionRow: View {
    @ObservedObject var connection: PeerConnection
    let isSelected: Bool
    let onSelect: () -> Void

    private var isEnabled: Bool {
        connection.state == .idle
    }

    var body: some View {
        Button(action: onSelect) {
            HStack {
                Image(systemName: isSelected ? "largecircle.fill.circle" : "circle")
                    .foregroundStyle(.blue)
                VStack(alignment: .leading, spacing: 2) {
                    Text(connection.peerName)
                        .font(.body)
                    Text("\(connection.peerHost) • \(stateLabel)")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
                Spacer()
            }
            .padding()
            .background(.background)
            .clipShape(RoundedRectangle(cornerRadius: 10))
            .overlay(
                RoundedRectangle(cornerRadius: 10)
                    .stroke(isSelected ? Color.blue : Color(nsColor: .separatorColor), lineWidth: 1)
            )
        }
        .buttonStyle(.plain)
        .disabled(!isEnabled)
        .opacity(isEnabled ? 1 : 0.5)
    }

    private var stateLabel: String {
        switch connection.state {
        case .connecting: return "Bağlanıyor…"
        case .idle: return "Hazır"
        case .sending: return "Gönderiliyor…"
        case .receiving: return "Alınıyor…"
        case .failed: return "Başarısız"
        case .closed: return "Kapalı"
        }
    }
}
