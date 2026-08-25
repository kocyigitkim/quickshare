// Shared types/constants between Electron main process and renderer.

// controlPort/autoReconnectPort are mutable: electron/main.ts may override them
// from QUICKSHARE_PORT_BASE so two instances can run side by side on one
// machine for local testing (discoveryPort stays fixed — it's the shared
// rendezvous port both instances broadcast/listen on to find each other).
export const TRANSFER_CONSTANTS = {
  controlPort: 47100,
  autoReconnectPort: 47101,
  discoveryPort: 47102,
  dataChannelCount: 4,
  dataChannelBasePortOffset: 10, // data channels = controlPort + 10 .. +13
  chunkSize: 4 * 1024 * 1024, // 4MB
  smallFileBatchThreshold: 64 * 1024, // files under this size are batched together
  discoveryAnnounceIntervalMs: 3000,
  discoveryStaleAfterMs: 10000,
  pairingConfirmTimeoutMs: 60000,
  // --- Kaldığı yerden devam (resume) ---
  /** Yarım dosyalar bu son ekle yazılır; ancak checksum doğrulanınca son adına taşınır. */
  partSuffix: '.qspart',
  /** Alıcı, kalıcı ilerleme günlüğünü en fazla bu sıklıkta diske yazar. */
  sessionJournalIntervalMs: 2000,
  /** Kopan bir gönderim için otomatik yeniden bağlanma denemeleri (ms cinsinden bekleme). */
  resumeBackoffMs: [1000, 2000, 4000, 8000, 15000, 15000, 30000, 30000, 60000, 60000],
  /** Yarım oturumlar bu süre sonunda (ve yarım dosyaları) temizlenir. */
  sessionRetentionMs: 7 * 24 * 60 * 60 * 1000,
}

export enum MessageType {
  hello = 0,
  manifest = 1,
  directory = 2,
  fileBegin = 3,
  fileData = 4,
  fileEnd = 5,
  symlink = 6,
  fileBatch = 7,
  dataChunk = 8,
  acknowledge = 9,
  skip = 10,
  complete = 11,
  cancel = 12,
  error = 13,
}

export enum ConflictPolicy {
  replace = 'replace',
  skip = 'skip',
}

export enum ItemKind {
  file = 'file',
  directory = 'directory',
  symlink = 'symlink',
}

export interface MigrationItem {
  relativePath: string // path relative to the sender's synthetic root namespace
  kind: ItemKind
  size: number
  mtimeMs: number
  mode: number // POSIX permission bits (best-effort on Windows)
  linkTarget?: string // set when kind === symlink
}

export interface TrustedPeer {
  id: string // remote LocalIdentity uuid
  name: string
  lastKnownHost: string
  lastKnownControlPort: number
  reconnectToken: string
  pairedAtMs: number
}

export interface DiscoveredDevice {
  identityId: string
  name: string
  host: string
  controlPort: number
  lastSeenMs: number
}

export type PeerState =
  | 'idle'
  | 'connecting'
  | 'reconnecting' // aktarım koptu, oturum kaldığı yerden sürdürülmek üzere yeniden bağlanılıyor
  | 'awaitingConfirmation'
  | 'incomingRequest' // receiver is waiting for the local user to accept/pick a destination
  | 'sending'
  | 'receiving'
  | 'failed'
  | 'closed'

/** Sent inside the hello payload (additive, older peers ignore it) so the
 *  receiver's accept prompt can say what is coming before anything streams. */
export interface TransferRequestSummary {
  items: number
  names: string[] // top-level item names, truncated to a handful
  kind: 'files' | 'apps'
}

export type AppLanguage = 'system' | 'en' | 'tr'

export interface ReceiveSettings {
  autoAccept: boolean
  defaultReceiveDir: string | null // null = ~/Downloads/QuickShare
  language: AppLanguage // 'system' resolves from the OS locale at render time
}

export interface InstalledApp {
  name: string
  path: string
  bundleId: string | null
  sizeBytes: number | null
}

/** Alıcının bir oturumda hangi dosyada nereye kadar geldiği. */
export interface ResumeFileState {
  relativePath: string
  /** 0'dan itibaren kesintisiz (delik olmayan) yazılmış bayt sayısı. */
  committed: number
  /** Dosya tamamlanmış ve checksum'u doğrulanmış. */
  done: boolean
}

/** 'paired' ack'ine eklenen, göndericinin nereden devam edeceğini söyleyen durum. */
export interface ResumeState {
  sessionId: string
  files: ResumeFileState[]
}

/** Alıcı tarafında kalıcılaşan oturum kaydı. */
export interface ReceiveSessionRecord {
  sessionId: string
  peerIdentityId: string
  peerName: string
  receiveRoot: string
  updatedAtMs: number
  files: Record<string, { size: number; committed: number; done: boolean; destPath: string }>
}

/** Gönderici tarafında kalıcılaşan oturum kaydı — yeniden bağlanınca aynı planı sürdürür. */
export interface SendSessionRecord {
  sessionId: string
  targetIdentityId: string
  roots: { absolutePath: string; namespacePrefix: string }[]
  conflictPolicy: ConflictPolicy
  createdAtMs: number
  updatedAtMs: number
  done: boolean
}

export interface TransferProgress {
  bytesTransferred: number
  totalBytes: number
  filesTransferred: number
  totalFiles: number
  currentPath: string | null // most recently started/active entry — several may be in flight concurrently
  bytesPerSecond: number
  channelBytes: number[] // cumulative bytes moved per channel for the whole transfer (files stream concurrently, sharing all 4 channels)
}

export interface TransferSummary {
  filesTransferred: number
  bytesTransferred: number
  durationMs: number
  skipped: string[]
  errors: string[]
}

export interface NetworkInterfaceInfo {
  name: string
  address: string
  family: 'IPv4' | 'IPv6'
  internal: boolean
}

export interface SendPlan {
  roots: { absolutePath: string; namespacePrefix: string }[]
  conflictPolicy: ConflictPolicy
}

export interface PeerSession {
  peerId: string
  peerName: string
  direction: 'send' | 'receive'
  state: PeerState
  progress: TransferProgress | null
  pairingCode: string | null // set while state === 'awaitingConfirmation'
  sessionId: string | null // kaldığı yerden devam için oturum kimliği
  reconnectAttempt: number | null // state === 'reconnecting' iken kaçıncı deneme
  request: TransferRequestSummary | null // set while state === 'incomingRequest' (and during 'awaitingConfirmation' when the hello carried one)
  errors: string[] // populated once the transfer completes (e.g. checksum mismatches)
}
