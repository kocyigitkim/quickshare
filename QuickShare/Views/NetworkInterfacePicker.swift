import SwiftUI

struct NetworkInterfacePicker: View {
    let interfaces: [NetworkInterface]
    @Binding var selection: NetworkInterface?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Ağ Arayüzü")
                .font(.headline)

            if interfaces.isEmpty {
                Text("Kullanılabilir arayüz bulunamadı.")
                    .foregroundStyle(.secondary)
            }

            ForEach(interfaces) { interface in
                Button {
                    selection = interface
                } label: {
                    HStack {
                        Image(systemName: selection == interface ? "largecircle.fill.circle" : "circle")
                            .foregroundStyle(.blue)
                        Image(systemName: interface.type == .wifi ? "wifi" : "cable.connector")
                        VStack(alignment: .leading) {
                            Text("\(interface.name) • \(interface.id)")
                                .font(.body)
                            Text(interface.address)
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
                            .stroke(selection == interface ? Color.blue : Color(nsColor: .separatorColor), lineWidth: 1)
                    )
                }
                .buttonStyle(.plain)
            }
        }
        .onAppear {
            if selection == nil {
                selection = interfaces.first
            }
        }
    }
}
