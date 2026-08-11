import SwiftUI

struct CompleteView: View {
    @Binding var path: [Screen]
    @EnvironmentObject private var appState: AppState

    var body: some View {
        VStack(spacing: 20) {
            Image(systemName: statusIcon)
                .font(.system(size: 48))
                .foregroundStyle(statusColor)

            Text(statusTitle)
                .font(.largeTitle.bold())

            if let summary {
                VStack(alignment: .leading, spacing: 10) {
                    LabeledContent("Aktarılan Veri", value: ByteCountFormatter.string(fromByteCount: Int64(summary.transferredBytes), countStyle: .file))
                    LabeledContent("Dosya Sayısı", value: "\(summary.transferredFiles)")
                    LabeledContent("Süre", value: durationText(summary.duration))
                    if !summary.failedFiles.isEmpty {
                        LabeledContent("Başarısız", value: "\(summary.failedFiles.count) dosya")
                    }
                    if let errorMessage = summary.errorMessage {
                        LabeledContent("Hata", value: errorMessage)
                    }
                }
                .padding()
                .frame(maxWidth: 420)
                .background(.background)
                .clipShape(RoundedRectangle(cornerRadius: 12))
                .overlay(RoundedRectangle(cornerRadius: 12).stroke(Color(nsColor: .separatorColor), lineWidth: 1))

                if !summary.failedFiles.isEmpty {
                    DisclosureGroup("Başarısız dosyaları göster") {
                        ScrollView {
                            VStack(alignment: .leading, spacing: 4) {
                                ForEach(summary.failedFiles, id: \.self) { path in
                                    Text(path).font(.caption).foregroundStyle(.secondary)
                                }
                            }
                        }
                        .frame(maxHeight: 120)
                    }
                    .frame(maxWidth: 420)
                }
            }

            Spacer()

            HStack {
                if appState.mode == .send, summary?.failed != true {
                    Button("Yeni Aktarım Gönder") {
                        sendMore()
                    }
                    .buttonStyle(.bordered)
                }

                Button("Bitti") {
                    // Keep the pairing alive in the background instead of tearing it
                    // down — it's now available from the tray for future transfers
                    // without redoing the connection dance.
                    appState.activePeerConnection?.beginListeningForManifests()
                    appState.activePeerConnection = nil
                    path.removeAll()
                }
                .buttonStyle(.borderedProminent)
            }
        }
        .padding(40)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .navigationTitle("Tamamlandı")
    }

    private var summary: TransferSummary? { appState.completionSummary }

    private var statusIcon: String {
        guard let summary else { return "checkmark.circle.fill" }
        if summary.failed { return "exclamationmark.triangle.fill" }
        return summary.failedFiles.isEmpty ? "checkmark.circle.fill" : "exclamationmark.circle.fill"
    }

    private var statusColor: Color {
        guard let summary else { return .blue }
        if summary.failed { return .orange }
        return summary.failedFiles.isEmpty ? .blue : .yellow
    }

    private var statusTitle: String {
        guard let summary else { return "Aktarım Tamamlandı" }
        if summary.failed { return "Aktarım Tamamlanamadı" }
        return summary.failedFiles.isEmpty ? "Aktarım Tamamlandı" : "Aktarım Tamamlandı (bazı dosyalar başarısız)"
    }

    /// Keeps the existing TCP connection open and hands control back to content
    /// selection so a whole new batch can be sent without redoing IP/port/code entry.
    private func sendMore() {
        appState.beginNewSessionIfNeeded()
        appState.manifest = nil
        appState.pendingItems = []
        appState.pendingSourceOverrides = [:]
        appState.progress = TransferProgress()
        appState.completionSummary = nil
        if path.count >= 2 {
            path.removeLast(2)
        }
    }

    private func durationText(_ seconds: TimeInterval) -> String {
        let minutes = Int(seconds) / 60
        let secs = Int(seconds) % 60
        return minutes > 0 ? "\(minutes) dk \(secs) sn" : "\(secs) sn"
    }
}
