import SwiftUI

struct SendView: View {
    @Binding var path: [Screen]
    @EnvironmentObject private var appState: AppState
    @ObservedObject private var connectionManager = ConnectionManager.shared
    @State private var isConnecting = false
    @State private var connectError: String?
    @State private var statusText = ""
    @State private var trustedPeers: [TrustedPeer] = []

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Gönder")
                        .font(.largeTitle.bold())
                    Text("Bu Mac'ten başka bir Mac'e veri aktar")
                        .foregroundStyle(.secondary)
                }

                NetworkInterfacePicker(interfaces: appState.interfaces, selection: $appState.selectedInterface)

                if !trustedPeers.isEmpty {
                    trustedPeersSection
                }

                VStack(alignment: .leading, spacing: 12) {
                    Text(trustedPeers.isEmpty ? "Hedef Mac" : "Yeni Bağlantı")
                        .font(.headline)

                    LabeledContent("IP Adresi") {
                        TextField("192.168.1.31", text: $appState.targetHost)
                            .textFieldStyle(.roundedBorder)
                    }

                    LabeledContent("Port") {
                        TextField("", value: $appState.port, format: .number.grouping(.never))
                            .textFieldStyle(.roundedBorder)
                    }

                    LabeledContent("Bağlantı Kodu") {
                        TextField("482913", text: $appState.connectionCode)
                            .textFieldStyle(.roundedBorder)
                    }
                }

                Label("Aynı yerel ağda olduğunuzdan emin olun.", systemImage: "info.circle")
                    .font(.footnote)
                    .foregroundStyle(.secondary)

                if isConnecting {
                    StatusBanner(text: statusText)
                }

                if let connectError {
                    Text(connectError)
                        .font(.footnote)
                        .foregroundStyle(.red)
                }

                Spacer()

                HStack {
                    Button("Geri") { path.removeLast() }
                    Spacer()
                    Button(isConnecting ? "Bağlanıyor…" : "Bağlan") {
                        connect()
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(isConnecting || appState.targetHost.isEmpty || appState.selectedInterface == nil)
                }
            }
            .padding(32)
        }
        .navigationTitle("Gönder")
        .onAppear { refreshTrustedPeers() }
    }

    private var trustedPeersSection: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Kayıtlı Bağlantılar")
                .font(.headline)
            Text("Daha önce eşleştirilmiş bir Mac'i seçin — PIN gerekmez.")
                .font(.footnote)
                .foregroundStyle(.secondary)

            VStack(spacing: 8) {
                ForEach(trustedPeers) { peer in
                    TrustedPeerRow(
                        peer: peer,
                        isLive: isLive(peer),
                        isConnecting: isConnecting
                    ) {
                        connectToTrusted(peer)
                    }
                }
            }
        }
    }

    private func isLive(_ peer: TrustedPeer) -> Bool {
        switch connectionManager.connection(for: peer.id)?.state {
        case .idle, .sending, .receiving: return true
        default: return false
        }
    }

    private func refreshTrustedPeers() {
        trustedPeers = TrustedPeerStore.all().sorted {
            ($0.lastConnectedAt ?? $0.createdAt) > ($1.lastConnectedAt ?? $1.createdAt)
        }
    }

    /// Reuses an already-live connection (e.g. one `AutoReconnectService` or the tray
    /// already established) instead of re-dialing, and otherwise reconnects silently
    /// with the stored token — no PIN, no manually re-typing host/port/code.
    private func connectToTrusted(_ peer: TrustedPeer) {
        connectError = nil
        isConnecting = true
        statusText = "Bağlanılıyor…"
        Task {
            do {
                let connection: PeerConnection
                if let existing = ConnectionManager.shared.connection(for: peer.id), isLive(peer) {
                    connection = existing
                } else {
                    connection = try await PairingService.reconnect(
                        to: peer, interface: appState.selectedInterface,
                        onStatus: { status in
                            Task { @MainActor in statusText = status }
                        }
                    )
                }
                appState.activePeerConnection = connection
                appState.transferService = connection.outbound
                appState.beginNewSessionIfNeeded()
                isConnecting = false
                path.append(.selectData)
            } catch {
                isConnecting = false
                connectError = error.localizedDescription
            }
        }
    }

    private func connect() {
        connectError = nil
        isConnecting = true
        statusText = "Başlatılıyor…"
        Task {
            do {
                let peer = try await PairingService.connect(
                    host: appState.targetHost,
                    port: appState.port,
                    interface: appState.selectedInterface,
                    connectionCode: appState.connectionCode,
                    onStatus: { status in
                        Task { @MainActor in statusText = status }
                    }
                )
                appState.activePeerConnection = peer
                appState.transferService = peer.outbound
                appState.beginNewSessionIfNeeded()
                isConnecting = false
                path.append(.selectData)
            } catch {
                isConnecting = false
                connectError = error.localizedDescription
            }
        }
    }
}

private struct TrustedPeerRow: View {
    let peer: TrustedPeer
    let isLive: Bool
    let isConnecting: Bool
    let onConnect: () -> Void

    var body: some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Circle()
                        .fill(isLive ? .green : .secondary)
                        .frame(width: 6, height: 6)
                    Text(peer.name)
                        .font(.subheadline.weight(.medium))
                }
                Text(peer.host)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Spacer()
            Button(isLive ? "Devam Et" : "Bağlan") {
                onConnect()
            }
            .disabled(isConnecting)
        }
        .padding(10)
        .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 8))
    }
}
