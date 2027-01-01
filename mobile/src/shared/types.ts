// Mirrors ../../../shared/types.ts (the Electron desktop app) exactly, so the
// wire protocol matches and phone <-> desktop transfers work. Kept as a
// plain copy rather than a cross-package import: RN's Metro bundler doesn't
// resolve files outside the project root without extra config, and this is
// pure data with no logic to drift.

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
  relativePath: string
  kind: ItemKind
  size: number
  mtimeMs: number
  mode: number
  linkTarget?: string
}

export interface TrustedPeer {
  id: string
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
  | 'sending'
  | 'receiving'
  | 'failed'
  | 'closed'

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
  pairingCode: string | null
  sessionId: string | null // kaldığı yerden devam için oturum kimliği
  reconnectAttempt: number | null // state === 'reconnecting' iken kaçıncı deneme
  errors: string[]
  durationMs: number | null
}

/** Encoded into the QR code shown on the receiving side for scan-to-pair. */
export interface QrPairingPayload {
  v: 1
  identityId: string
  deviceName: string
  host: string
  controlPort: number
}
