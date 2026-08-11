import SwiftUI

struct RootView: View {
    @EnvironmentObject private var appState: AppState
    @State private var path: [Screen] = []

    var body: some View {
        NavigationStack(path: $path) {
            HomeView(path: $path)
                .navigationDestination(for: Screen.self) { screen in
                    destination(for: screen)
                }
        }
        .task {
            await appState.bootstrap()
        }
    }

    @ViewBuilder
    private func destination(for screen: Screen) -> some View {
        switch screen {
        case .send:
            SendView(path: $path)
        case .receive:
            ReceiveView(path: $path)
        case .selectData:
            SelectionView(path: $path)
        case .transfer:
            TransferView(path: $path)
        case .complete:
            CompleteView(path: $path)
        }
    }
}
