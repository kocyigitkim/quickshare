import SwiftUI

struct HomeView: View {
    @Binding var path: [Screen]
    @EnvironmentObject private var appState: AppState

    var body: some View {
        VStack(spacing: 24) {
            Image(systemName: "laptopcomputer.and.arrow.down")
                .font(.system(size: 56))
                .foregroundStyle(.blue)

            VStack(spacing: 4) {
                Text("QuickShare")
                    .font(.system(size: 34, weight: .bold))
                Text("Mac'ler arasında veri taşıma")
                    .font(.title3)
                    .foregroundStyle(.secondary)
            }

            ForEach(appState.pendingSenderSessions) { session in
                InterruptedSessionBanner(session: session) {
                    appState.mode = .send
                    appState.resume(session: session)
                    path.append(.send)
                } onDelete: {
                    SenderSessionStore.clear(sessionId: session.sessionId)
                    appState.refreshPendingSenderSessions()
                }
                .frame(maxWidth: 420)
            }

            VStack(spacing: 12) {
                ModeButton(
                    icon: "arrow.up.right.square",
                    title: "Bu Mac'ten Gönder"
                ) {
                    appState.mode = .send
                    path.append(.send)
                }

                ModeButton(
                    icon: "arrow.down.left.square",
                    title: "Bu Mac'e Al"
                ) {
                    appState.mode = .receive
                    path.append(.receive)
                }
            }
            .frame(maxWidth: 420)

            Label("Yerel ağ üzerinden hızlı aktarım", systemImage: "wifi")
                .font(.footnote)
                .foregroundStyle(.secondary)
        }
        .padding(40)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .onAppear {
            appState.refreshPendingSenderSessions()
        }
    }
}

private struct InterruptedSessionBanner: View {
    let session: SenderSessionRecord
    let onResume: () -> Void
    let onDelete: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label("Yarım Kalan Aktarım Bulundu", systemImage: "exclamationmark.arrow.circlepath")
                .font(.headline)
            Text("\(session.sourceUsername) • \(ByteCountFormatter.string(fromByteCount: Int64(session.totalBytes), countStyle: .file))")
                .font(.caption)
                .foregroundStyle(.secondary)
            HStack {
                Button("Sil", role: .destructive, action: onDelete)
                Spacer()
                Button("Devam Et", action: onResume)
                    .buttonStyle(.borderedProminent)
            }
        }
        .padding()
        .background(.orange.opacity(0.1))
        .clipShape(RoundedRectangle(cornerRadius: 10))
        .overlay(RoundedRectangle(cornerRadius: 10).stroke(.orange.opacity(0.4), lineWidth: 1))
    }
}

private struct ModeButton: View {
    let icon: String
    let title: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack {
                Image(systemName: icon)
                    .font(.title2)
                    .foregroundStyle(.blue)
                Text(title)
                    .font(.headline)
                Spacer()
                Image(systemName: "chevron.right")
                    .foregroundStyle(.secondary)
            }
            .padding()
            .background(.background)
            .clipShape(RoundedRectangle(cornerRadius: 12))
            .overlay(
                RoundedRectangle(cornerRadius: 12)
                    .stroke(Color(nsColor: .separatorColor), lineWidth: 1)
            )
        }
        .buttonStyle(.plain)
    }
}
