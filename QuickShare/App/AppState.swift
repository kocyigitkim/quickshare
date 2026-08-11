import Foundation

@MainActor
final class AppState: ObservableObject {
    @Published var mode: AppMode?

    @Published var interfaces: [NetworkInterface] = []
    @Published var isLoadingInterfaces = true
    @Published var selectedInterface: NetworkInterface?

    @Published var port: UInt16 = TransferConstants.defaultPort
    @Published var targetHost: String = ""
    @Published var connectionCode: String = ""

    @Published var users: [UserAccount] = []
    @Published var isLoadingUsers = true
    @Published var selectedUser: UserAccount?
    @Published var selectedCategories: Set<MigrationCategory> = Set(
        MigrationCategory.allCases.filter(\.isDefaultSelected)
    )

    @Published var installedApps: [InstalledApplication] = []
    @Published var isLoadingApps = true
    @Published var selectedAppPaths: Set<String> = []
    @Published var includeAppData = true
    @Published var conflictPolicy: ConflictPolicy = .replace

    @Published var transferState: TransferState = .idle
    @Published var errorMessage: String?
    @Published var progress = TransferProgress()
    @Published var completionSummary: TransferSummary?
    @Published var manifest: MigrationManifest?
    @Published var pendingSenderSessions: [SenderSessionRecord] = []

    /// Human-readable status shown while an async operation is in flight (§53, §110+).
    @Published var statusText: String = ""
    @Published var isBusy = false

    var pendingItems: [MigrationItem] = []
    var pendingSourceOverrides: [String: URL] = [:]
    var pendingTempFiles: [URL] = []
    var currentSessionId = UUID()
    /// True right after `resume(session:)`; the next migration must reuse `currentSessionId`
    /// instead of generating a fresh one. Consumed by `beginNewSessionIfNeeded()`.
    private var isResumingSession = false

    /// The socket used for the legacy single-session wizard (SelectionView/TransferView).
    /// Once a pairing completes via `PairingService`, this is swapped to point at the
    /// relevant half (`outbound` for sending, `inbound` for receiving) of the resulting
    /// `PeerConnection`, so the existing manifest/tree code needs no further changes.
    var transferService = TransferService()
    @Published var activePeerConnection: PeerConnection?
    let appSizeCache = AppSizeCache()
    var activeTransferTask: Task<Void, Never>?
    private var didBootstrap = false

    func cancelTransfer() {
        activeTransferTask?.cancel()
        // A suspended network read/write is not itself cancellation-aware, so closing
        // the socket is what actually unblocks it.
        transferService.close()
    }

    /// Deletes scratch `.tar` archives created for app bundles (`AppBundleArchiver`)
    /// once a send finishes — successfully or not, they're never needed again.
    func cleanUpPendingTempFiles() {
        let files = pendingTempFiles
        pendingTempFiles = []
        guard !files.isEmpty else { return }
        Task.detached(priority: .utility) {
            for url in files { try? FileManager.default.removeItem(at: url) }
        }
    }

    /// Runs every startup scan off the main actor so launching the app never blocks the UI.
    func bootstrap() async {
        guard !didBootstrap else { return }
        didBootstrap = true

        refreshPendingSenderSessions()

        async let interfacesResult = Task.detached { NetworkInterfaceScanner.listInterfaces() }.value
        async let usersResult = Task.detached { UserAccountScanner.listAccounts() }.value
        async let appsResult = Task.detached { AppScanner.scan() }.value

        interfaces = await interfacesResult
        isLoadingInterfaces = false
        selectedInterface = interfaces.first

        AutoReconnectService.shared.start(interface: nil)

        users = await usersResult
        isLoadingUsers = false
        selectedUser = users.first

        installedApps = await appsResult
        isLoadingApps = false
    }

    func refreshPendingSenderSessions() {
        Task.detached {
            let sessions = SenderSessionStore.all()
            await MainActor.run { self.pendingSenderSessions = sessions }
        }
    }

    func resume(session: SenderSessionRecord) {
        currentSessionId = session.sessionId
        isResumingSession = true
        selectedUser = users.first { $0.username == session.sourceUsername }
        selectedCategories = Set(session.categories.compactMap(MigrationCategory.init(rawValue:)))
        selectedAppPaths = Set(session.appPaths)
    }

    /// Every new migration needs its own session id — reusing a stale one makes the
    /// receiver's resume bookkeeping think everything was already transferred, so the
    /// transfer appears to "finish instantly". Only an explicit `resume(session:)` keeps
    /// the old id; every other path into Send/Selection gets a fresh one.
    func beginNewSessionIfNeeded() {
        if isResumingSession {
            isResumingSession = false
        } else {
            currentSessionId = UUID()
        }
    }

    func setStatus(_ text: String, busy: Bool = true) {
        statusText = text
        isBusy = busy
    }

    func clearStatus() {
        statusText = ""
        isBusy = false
    }
}
