import SwiftUI

/// Registers the Finder Services-menu handler. NSServices dispatch goes through
/// `NSApp.servicesProvider`, which has no SwiftUI equivalent, so this AppKit-side
/// delegate is the one unavoidable bit of glue.
final class QuickShareAppDelegate: NSObject, NSApplicationDelegate {
    private let finderShareHandler = FinderShareHandler()

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.servicesProvider = finderShareHandler
        NSUpdateDynamicServices()
    }
}

@main
struct QuickShareApp: App {
    @NSApplicationDelegateAdaptor(QuickShareAppDelegate.self) private var appDelegate
    @StateObject private var appState = AppState()
    @StateObject private var connectionManager = ConnectionManager.shared

    var body: some Scene {
        WindowGroup(id: "main") {
            RootView()
                .environmentObject(appState)
                .environmentObject(connectionManager)
                .frame(minWidth: 640, minHeight: 520)
        }
        .windowResizability(.contentSize)

        WindowGroup(id: "peerTransfer", for: UUID.self) { $peerId in
            PeerTransferWindowContainer(peerId: peerId)
                .environmentObject(connectionManager)
        }

        MenuBarExtra {
            TrayPopupView()
                .environmentObject(connectionManager)
        } label: {
            Image(systemName: "arrow.left.arrow.right.circle")
        }
        .menuBarExtraStyle(.window)
    }
}
