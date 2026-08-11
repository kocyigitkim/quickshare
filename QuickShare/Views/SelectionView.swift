import Foundation
import SwiftUI

struct SelectionView: View {
    @Binding var path: [Screen]
    @EnvironmentObject private var appState: AppState
    @State private var isPreparing = false
    @State private var prepareError: String?
    @State private var scanStatusText = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            VStack(alignment: .leading, spacing: 4) {
                Text("Aktarılacak İçerik")
                    .font(.largeTitle.bold())
                Text("Kullanıcı ve taşınacak verileri seç")
                    .foregroundStyle(.secondary)
            }

            HStack(alignment: .top, spacing: 20) {
                VStack(alignment: .leading, spacing: 8) {
                    Text("Kullanıcılar").font(.headline)
                    if appState.isLoadingUsers {
                        ProgressView("Kullanıcılar taranıyor…").controlSize(.small)
                    } else {
                        ForEach(appState.users) { user in
                            Button {
                                appState.selectedUser = user
                            } label: {
                                HStack {
                                    Image(systemName: appState.selectedUser == user ? "largecircle.fill.circle" : "circle")
                                        .foregroundStyle(.blue)
                                    VStack(alignment: .leading) {
                                        Text(user.username)
                                        Text(user.homeDirectory.path)
                                            .font(.caption)
                                            .foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                }
                                .padding(8)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        VStack(alignment: .leading, spacing: 8) {
                            HStack {
                                Text("Kişisel Dosyalar").font(.headline)
                                Spacer()
                                selectAllButtons(
                                    onAll: { appState.selectedCategories = Set(MigrationCategory.allCases) },
                                    onNone: { appState.selectedCategories.removeAll() }
                                )
                            }
                            ForEach(MigrationCategory.allCases) { category in
                                Toggle(category.displayName, isOn: binding(for: category))
                            }
                        }

                        VStack(alignment: .leading, spacing: 8) {
                            HStack {
                                Text("Uygulamalar").font(.headline)
                                Spacer()
                                if !appState.installedApps.isEmpty {
                                    selectAllButtons(
                                        onAll: { appState.selectedAppPaths = Set(appState.installedApps.map(\.id)) },
                                        onNone: { appState.selectedAppPaths.removeAll() }
                                    )
                                }
                            }
                            if appState.isLoadingApps {
                                ProgressView("Uygulamalar taranıyor…").controlSize(.small)
                            } else if appState.installedApps.isEmpty {
                                Text("Uygulama bulunamadı.").font(.caption).foregroundStyle(.secondary)
                            } else {
                                ForEach(appState.installedApps) { app in
                                    Toggle(isOn: appBinding(for: app)) {
                                        HStack {
                                            Text(app.name)
                                            Spacer()
                                            AppSizeLabel(app: app)
                                        }
                                    }
                                }
                            }
                        }

                        Toggle("Uygulama Verileri (Application Support, Preferences, Containers)", isOn: $appState.includeAppData)
                            .font(.subheadline)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }

            if let user = appState.selectedUser, PermissionHelper.hasInaccessiblePaths(
                appState.selectedCategories.map { $0.path(for: user) }
            ) {
                Button {
                    PermissionHelper.openFullDiskAccessSettings()
                } label: {
                    Label("Bazı klasörlere erişilemiyor — Tam Disk Erişimi izni gerekebilir", systemImage: "lock.fill")
                        .font(.footnote)
                }
                .buttonStyle(.plain)
                .foregroundStyle(.orange)
            }

            if isPreparing {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text(scanStatusText.isEmpty ? "Hazırlanıyor…" : scanStatusText)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }

            if let prepareError {
                Text(prepareError).font(.footnote).foregroundStyle(.red)
            }

            Spacer()

            HStack {
                Button("Geri") { path.removeLast() }
                Spacer()
                Button(isPreparing ? "Hazırlanıyor…" : "Devam Et") {
                    prepareAndSendManifest()
                }
                .buttonStyle(.borderedProminent)
                .disabled(
                    isPreparing || appState.selectedUser == nil
                        || (appState.selectedCategories.isEmpty && appState.selectedAppPaths.isEmpty)
                )
            }
        }
        .padding(32)
        .navigationTitle("İçerik Seç")
    }

    private func selectAllButtons(onAll: @escaping () -> Void, onNone: @escaping () -> Void) -> some View {
        HStack(spacing: 8) {
            Button("Tümünü Seç", action: onAll).font(.caption)
            Button("Temizle", action: onNone).font(.caption)
        }
        .buttonStyle(.plain)
        .foregroundStyle(.blue)
    }

    private func binding(for category: MigrationCategory) -> Binding<Bool> {
        Binding(
            get: { appState.selectedCategories.contains(category) },
            set: { isOn in
                if isOn {
                    appState.selectedCategories.insert(category)
                } else {
                    appState.selectedCategories.remove(category)
                }
            }
        )
    }

    private func appBinding(for app: InstalledApplication) -> Binding<Bool> {
        Binding(
            get: { appState.selectedAppPaths.contains(app.id) },
            set: { isOn in
                if isOn {
                    appState.selectedAppPaths.insert(app.id)
                } else {
                    appState.selectedAppPaths.remove(app.id)
                }
            }
        )
    }

    private func prepareAndSendManifest() {
        guard let user = appState.selectedUser else { return }
        isPreparing = true
        prepareError = nil
        scanStatusText = "Taranıyor…"

        let categories = appState.selectedCategories
        let apps = appState.installedApps.filter { appState.selectedAppPaths.contains($0.id) }
        let includeAppData = appState.includeAppData

        Task {
            let scanResult = await Task.detached(priority: .userInitiated) { () -> MigrationScanResult in
                MigrationScanner.scan(
                    user: user,
                    categories: categories,
                    apps: apps,
                    includeAppData: includeAppData,
                    onProgress: { progress in
                        Task { @MainActor in
                            scanStatusText = "\(progress.label) taranıyor… \(progress.itemsFound) öğe bulundu"
                        }
                    }
                )
            }.value

            guard scanResult.items.contains(where: { $0.type == .file }) else {
                isPreparing = false
                prepareError = "Seçilen içerikte aktarılacak dosya bulunamadı."
                return
            }

            scanStatusText = "Manifest gönderiliyor…"

            let manifest = MigrationManifest(
                sessionId: appState.currentSessionId,
                sourceHost: Host.current().localizedName ?? "Mac",
                users: [MigrationUser(sourceUsername: user.username, targetUsername: user.username)],
                items: scanResult.items,
                totalBytes: scanResult.items.reduce(0) { $0 + $1.size },
                totalFiles: UInt64(scanResult.items.filter { $0.type == .file }.count)
            )

            SenderSessionStore.save(SenderSessionRecord(
                sessionId: manifest.sessionId,
                sourceUsername: user.username,
                categories: categories.map(\.rawValue),
                appPaths: Array(appState.selectedAppPaths),
                totalBytes: manifest.totalBytes,
                totalFiles: manifest.totalFiles
            ))

            do {
                try await appState.transferService.sendManifest(manifest)
                scanStatusText = "Karşı tarafın onayı bekleniyor…"
                let completedPaths = try await appState.transferService.awaitResumeInfo()

                let filteredItems = scanResult.items.filter { item in
                    item.type != .file || !completedPaths.contains(item.relativePath)
                }
                guard filteredItems.contains(where: { $0.type == .file }) else {
                    isPreparing = false
                    prepareError = "Bu içerik daha önce tamamen aktarılmış görünüyor. Farklı içerik seçin veya yeni bir aktarım başlatın."
                    SenderSessionStore.clear(sessionId: manifest.sessionId)
                    return
                }

                appState.manifest = manifest
                appState.pendingItems = filteredItems
                appState.pendingSourceOverrides = scanResult.sourceOverrides
                appState.pendingTempFiles = scanResult.tempFilesToCleanup
                isPreparing = false
                path.append(.transfer)
            } catch {
                isPreparing = false
                prepareError = error.localizedDescription
            }
        }
    }
}

private struct AppSizeLabel: View {
    let app: InstalledApplication
    @EnvironmentObject private var appState: AppState

    var body: some View {
        Group {
            if let size = appState.appSizeCache.size(for: app) {
                Text(ByteCountFormatter.string(fromByteCount: size, countStyle: .file))
            } else {
                ProgressView().controlSize(.mini)
            }
        }
        .font(.caption)
        .foregroundStyle(.secondary)
    }
}
