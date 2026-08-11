import SwiftUI

struct StatusBanner: View {
    let text: String

    var body: some View {
        if !text.isEmpty {
            HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                Text(text).font(.footnote).foregroundStyle(.secondary)
            }
            .padding(.vertical, 4)
        }
    }
}
