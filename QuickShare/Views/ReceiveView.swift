import SwiftUI

struct ReceiveView: View {
    @Binding var path: [Screen]
    @EnvironmentObject private var appState: AppState
    @State private var isListening = false
    @State private var connectedPeer: PeerConnection?
    @State private var listenError: String?
    @State private var statusText = ""

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Al")
                        .font(.largeTitle.bold())
                    Text("Bu Mac üzerinde aktarımı bekle")
                        .foregroundStyle(.secondary)
                }

                NetworkInterfacePicker(interfaces: appState.interfaces, selection: $appState.selectedInterface)

                LabeledContent("Port") {
                    TextField("", value: $appState.port, format: .number.grouping(.never))
                        .textFieldStyle(.roundedBorder)
                }

                if isListening, appState.manifest == nil {
                    VStack(alignment: .leading, spacing: 6) {
                        Label(
                            connectedPeer == nil ? "Dinlemeye Hazır" : "Bağlantı Alındı: \(connectedPeer!.peerName)",
                            systemImage: connectedPeer == nil ? "dot.radiowaves.left.and.right" : "checkmark.circle"
                        )
                        .font(.headline)
                        Text("Adres: \(appState.selectedInterface?.address ?? "-")")
                        Text("Port: \(appState.port)")
                        Text("Bağlantı Kodu: \(appState.connectionCode)")
                    }
                    .padding()
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(.blue.opacity(0.1))
                    .clipShape(RoundedRectangle(cornerRadius: 10))

                    Label("Gönderen Mac bu bilgileri kullanarak bağlanacak.", systemImage: "info.circle")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }

                if let manifest = appState.manifest {
                    IncomingManifestCard(
                        manifest: manifest,
                        senderName: connectedPeer?.peerName ?? "-",
                        conflictPolicy: $appState.conflictPolicy
                    ) {
                        Task {
                            let completed = SessionStore.completedPaths(for: manifest.sessionId)
                            try? await appState.transferService.sendResumeInfo(completedPaths: completed)
                            path.append(.transfer)
                        }
                    } onReject: {
                        appState.manifest = nil
                        if let peer = connectedPeer {
                            ConnectionManager.shared.remove(peer)
                            appState.activePeerConnection = nil
                            connectedPeer = nil
                        } else {
                            appState.transferService.close()
                        }
                        isListening = false
                    }
                }

                if isListening, appState.manifest == nil {
                    StatusBanner(text: statusText)
                }

                if let listenError {
                    Text(listenError)
                        .font(.footnote)
                        .foregroundStyle(.red)
                }

                Spacer()

                HStack {
                    Button("Geri") { path.removeLast() }
                    Spacer()
                    if appState.manifest == nil {
                        Button(isListening ? "Dinliyor…" : "Dinlemeyi Başlat") {
                            startListening()
                        }
                        .buttonStyle(.borderedProminent)
                        .disabled(isListening || appState.selectedInterface == nil)
                    }
                }
            }
            .padding(32)
        }
        .navigationTitle("Al")
    }

    private func startListening() {
        listenError = nil
        appState.connectionCode = ConnectionCodeGenerator.generate()
        isListening = true
        statusText = "Başlatılıyor…"

        Task {
            do {
                let peer = try await PairingService.awaitIncoming(
                    port: appState.port,
                    interface: appState.selectedInterface,
                    expectedCode: appState.connectionCode,
                    onStatus: { status in
                        Task { @MainActor in statusText = status }
                    }
                )
                connectedPeer = peer
                appState.activePeerConnection = peer
                appState.transferService = peer.inbound
                statusText = "Manifest alınıyor…"
                let manifest = try await appState.transferService.receiveManifest()
                appState.manifest = manifest
            } catch {
                isListening = false
                listenError = error.localizedDescription
            }
        }
    }
}

private struct IncomingManifestCard: View {
    let manifest: MigrationManifest
    let senderName: String
    @Binding var conflictPolicy: ConflictPolicy
    let onAccept: () -> Void
    let onReject: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Gelen Aktarım").font(.title2.bold())
            LabeledContent("Kaynak", value: senderName)
            LabeledContent("Kullanıcılar", value: manifest.users.map(\.sourceUsername).joined(separator: ", "))
            LabeledContent("Dosya Sayısı", value: manifest.totalFiles.formatted())
            LabeledContent("Toplam Veri", value: ByteCountFormatter.string(fromByteCount: Int64(manifest.totalBytes), countStyle: .file))

            Picker("Çakışma", selection: $conflictPolicy) {
                ForEach(ConflictPolicy.allCases) { policy in
                    Text(policy.displayName).tag(policy)
                }
            }
            .pickerStyle(.radioGroup)

            HStack {
                Button("Reddet", role: .destructive, action: onReject)
                Spacer()
                Button("Kabul Et", action: onAccept)
                    .buttonStyle(.borderedProminent)
            }
        }
        .padding()
        .background(.background)
        .clipShape(RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(Color(nsColor: .separatorColor), lineWidth: 1))
    }
}
