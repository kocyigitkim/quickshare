import SwiftUI

struct TransferProgressCard: View {
    let progress: TransferProgress

    var body: some View {
        VStack(spacing: 20) {
            VStack(spacing: 12) {
                Text(percentageText).font(.system(size: 44, weight: .bold))
                ProgressView(value: progress.fraction)
                Text(byteCountText).foregroundStyle(.secondary)
            }
            .padding()
            .frame(maxWidth: .infinity)
            .background(.background)
            .clipShape(RoundedRectangle(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).stroke(Color(nsColor: .separatorColor), lineWidth: 1))

            HStack(spacing: 24) {
                statTile("Hız", speedText)
                statTile("Dosyalar", "\(progress.transferredFiles)/\(progress.totalFiles)")
                statTile("Kalan Süre", etaText)
            }

            if !progress.currentFile.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Şu An Aktarılan").font(.headline)
                    Text(progress.currentFile).foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    private var percentageText: String {
        "\(Int(progress.fraction * 100))%"
    }

    private var byteCountText: String {
        let formatter = ByteCountFormatter()
        formatter.countStyle = .file
        return "\(formatter.string(fromByteCount: Int64(progress.transferredBytes))) / \(formatter.string(fromByteCount: Int64(progress.totalBytes)))"
    }

    private var speedText: String {
        ByteCountFormatter.string(fromByteCount: Int64(progress.bytesPerSecond), countStyle: .file) + "/sn"
    }

    private var etaText: String {
        guard let eta = progress.etaSeconds else { return "-" }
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
