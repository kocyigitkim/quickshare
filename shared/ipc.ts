// IPC contract between preload bridge (window.quickshare) and the main process.
import type { ConflictPolicy, DiscoveredDevice, InstalledApp, PeerSession, ReceiveSettings, TrustedPeer } from './types.js'

export interface AppVersionInfo {
  /** package.json "version" — paketlenmiş uygulamada app.getVersion(). */
  version: string
  electron: string
  chrome: string
  platform: NodeJS.Platform
  arch: string
}

export interface QuickShareApi {
  listTrustedPeers(): Promise<TrustedPeer[]>
  forgetTrustedPeer(peerId: string): Promise<void>
  listSessions(): Promise<PeerSession[]>

  pickFiles(): Promise<string[]>
  getPathForFile(file: File): string
  /** apps: .app bundles (macOS) to send; includeData selects whether their
   *  Application Support / Preferences / Containers data goes along under the
   *  __apps__ namespace, or just the bundle itself. */
  startTransfer(params: {
    targetIdentityId: string
    paths: string[]
    apps?: { path: string; includeData: boolean }[]
    conflictPolicy: ConflictPolicy
  }): Promise<{ peerId: string }>
  /** destDir: receive destination chosen on the pairing screen (first-time pairing doubles as the accept prompt). */
  confirmPairing(peerId: string, destDir?: string): Promise<void>
  rejectPairing(peerId: string): Promise<void>
  /** Answer an 'incomingRequest' session (trusted sender, auto-accept off). */
  respondToIncoming(peerId: string, response: { accept: boolean; destDir?: string }): Promise<void>
  cancelTransfer(peerId: string): Promise<void>

  getSettings(): Promise<ReceiveSettings>
  setSettings(patch: Partial<ReceiveSettings>): Promise<ReceiveSettings>
  /** Native directory picker; resolves null when dismissed. */
  chooseDirectory(): Promise<string | null>
  /** macOS: top-level /Applications (+ ~/Applications) bundles. Empty list elsewhere. */
  listApplications(): Promise<InstalledApp[]>
  /** Sürüm/ortam bilgisi — hata bildiriminde ve "Hakkında" gösteriminde kullanılır. */
  getAppVersion(): Promise<AppVersionInfo>

  onDevicesChanged(cb: (devices: DiscoveredDevice[]) => void): () => void
  onSessionsChanged(cb: (sessions: PeerSession[]) => void): () => void
  onError(cb: (peerId: string, message: string) => void): () => void
}

declare global {
  interface Window {
    quickshare: QuickShareApi
  }
}
