// Two ways a control connection gets established:
//  - manual (port 47100, always listening): a not-yet-trusted device connects
//    in; both sides see the same 6-digit code and must confirm it matches
//    (Bluetooth-style numeric comparison) before anything is trusted.
//  - auto-reconnect (port 47101, always listening): an already-trusted peer
//    reconnects using its stored token — no code, no prompt.

import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { statSync } from 'node:fs'
import { createServer, createConnection, type Socket, type Server } from 'node:net'
import {
  ConflictPolicy,
  MessageType,
  TRANSFER_CONSTANTS,
  type PeerSession,
  type PeerState,
  type SendPlan,
  type TransferProgress,
  type TransferRequestSummary,
  type TrustedPeer,
  type ResumeState,
  type ReceiveSessionRecord,
  type SendSessionRecord,
} from '../shared/types.js'
import { log, type Logger } from '../shared/logger.js'
import { encodeFrame, encodeJsonFrame, FrameDecoder, type Frame } from './protocol.js'
import { LocalIdentity, TrustedPeerStore, generateConnectionCode } from './identity.js'
import { SettingsStore } from './settings.js'
import { DataChannelPool, fallbackDataPorts } from './dataChannels.js'
import { TransferService, NO_JOURNAL, type ReceiveJournal } from './transfer.js'
import { ReceiveSessionStore, SendSessionStore } from './sessions.js'
import { resolveReceiveRoot } from './filesystem.js'
import { appSendRoots, buildAppsDestMap, type AppsDestMap } from './apps.js'
import type { DiscoveryService } from './discovery.js'

type PairingMessage =
  | { kind: 'code'; code: string }
  | { kind: 'confirm'; accepted: boolean }
  // resume: eklemeli alan — eski/uyumsuz eşler yok sayar ve baştan gönderir.
  // dataPorts: alıcının bu oturum için işletim sisteminden aldığı gerçek
  // veri kanalı portları. Sabit portlar iki eşten aynı anda gelen aktarımda
  // çakışıyordu; alan yoksa gönderici eski sabit portlara düşer.
  | { kind: 'paired'; reconnectToken: string; resume?: ResumeState; dataPorts?: number[] }

class PeerConnection extends EventEmitter {
  state: PeerState = 'connecting'
  name = ''
  pairingCode: string | null = null
  localConfirmed: boolean | null = null
  remoteConfirmed: boolean | null = null
  plan: SendPlan | null = null
  requestSummary: TransferRequestSummary | null = null // from hello.summary (may be absent from old/mobile peers)
  pendingReconnectToken: string | null = null // trusted token to echo in the deferred 'paired' ack (incomingRequest path)
  chosenDestDir: string | null = null // destination picked on the confirm screen (manual first-time pairing)
  pendingIdentityId: string | null = null
  pendingControlPort: number | null = null
  finalized = false
  /** Aktarım özeti alındı mı — kontrol soketinin kapanışı temiz mi, kopma mı ayırt eder. */
  transferSettled = false
  /** Kaldığı yerden devam için oturum kimliği (hello ile taşınır). */
  sessionId: string | null = null
  /** Alıcının bildirdiği devam noktaları ('paired' ack'inden). */
  resume: ResumeState | null = null
  /** Alıcının bildirdiği veri kanalı portları ('paired' ack'inden). */
  dataPorts: number[] | null = null
  /** Kaçıncı yeniden bağlanma denemesi (0 = ilk deneme). */
  resumeAttempt = 0
  /** Kullanıcı iptal etti — yeniden bağlanma denenmez. */
  userCancelled = false
  /**
   * Kullanıcı bu oturumu bir onay ekranında AÇIKÇA kabul etti mi.
   * `__apps__` eşlemesi /Applications ve ~/Library altına yazma açtığı için
   * yalnızca bu bayrak true iken etkinleşir — gönderenin kendi beyanına
   * (hello.summary.kind) güvenmek yeterli değil.
   */
  userAccepted = false
  /**
   * Yönetici tarafından takılır. true dönerse bu kopma kalıcı bir hata
   * değildir: oturum yeniden bağlanıp kaldığı yerden sürdürülecektir.
   */
  onFailure: ((message: string, cause?: unknown) => boolean) | null = null
  errors: string[] = []
  confirmTimer: ReturnType<typeof setTimeout> | null = null
  readonly channels: DataChannelPool
  readonly transfer: TransferService
  readonly log: Logger

  constructor(readonly id: string, readonly role: 'initiator' | 'responder', readonly control: Socket) {
    super()
    // Kısa korelasyon kimliği: bu oturumun tüm log satırları (pairing,
    // channels, transfer) aynı sid ile etiketlenir.
    const sid = id.slice(0, 8)
    this.log = log('pairing', sid)
    this.channels = new DataChannelPool(sid)
    this.transfer = new TransferService(sid)
    this.log.info('peer.created', {
      role,
      remote: control.remoteAddress ?? null,
      remotePort: control.remotePort ?? null,
      localPort: control.localPort ?? null,
    })
    this.transfer.on('progress', (p: TransferProgress) => this.emit('progress', p))
    control.on('close', (hadError) => {
      this.log.debug('control.close', { hadError, state: this.state, finalized: this.finalized })
      this.clearConfirmTimer()
      // Yeniden bağlanma sırada: fail() soketi zaten kapattı, buradan gelen
      // geç 'close' olayı oturumu 'tamamlandı' gösteremez.
      if (this.state === 'reconnecting') return
      // A close before pairing finalized (e.g. the receiver rejected the
      // incoming request) is a failure, not a normal end-of-session.
      if (!this.finalized && (this.state === 'connecting' || this.state === 'awaitingConfirmation' || this.state === 'incomingRequest')) {
        this.fail('Bağlantı beklenmedik şekilde kapandı')
        return
      }
      // Aktarım henüz bitmemişken kontrol soketinin kapanması temiz bir
      // bitiş değildir. Gönderim döngüsünü durdurmazsak karşı taraf yokken
      // byte yazmaya devam eder ve oturum kullanıcıya 'başarılı' görünür.
      if (this.state === 'sending' && !this.transferSettled) {
        this.transfer.cancel()
        this.fail('Bağlantı aktarım sırasında koptu')
        return
      }
      this.setState(this.state === 'failed' ? 'failed' : 'closed')
    })
  }

  setState(state: PeerState): void {
    if (state !== this.state) this.log.info('state', { from: this.state, to: state })
    this.state = state
    this.emit('changed')
  }

  /** A code (or incoming-request prompt) left unanswered on either side must not wait forever. */
  armConfirmTimer(): void {
    this.clearConfirmTimer()
    this.confirmTimer = setTimeout(() => {
      this.confirmTimer = null
      if (!this.finalized && (this.state === 'awaitingConfirmation' || this.state === 'incomingRequest')) {
        this.log.error('confirm.timeout', new Error('pairing confirmation timed out'), {
          state: this.state,
          waitedMs: TRANSFER_CONSTANTS.pairingConfirmTimeoutMs,
          localConfirmed: this.localConfirmed,
          remoteConfirmed: this.remoteConfirmed,
        })
        this.fail('Eşleşme zaman aşımına uğradı')
      }
    }, TRANSFER_CONSTANTS.pairingConfirmTimeoutMs)
  }

  clearConfirmTimer(): void {
    if (this.confirmTimer) {
      clearTimeout(this.confirmTimer)
      this.confirmTimer = null
    }
  }

  fail(message: string, cause?: unknown): void {
    this.clearConfirmTimer()
    this.log.error('peer.failed', cause ?? new Error(message), {
      message,
      state: this.state,
      finalized: this.finalized,
      channels: this.channels.stats(),
    })
    this.control.destroy()
    this.channels.closeAll()
    // Sürdürülebilir bir kopmaysa oturum 'failed' olmaz: durum
    // 'reconnecting'e geçer ve arka planda kaldığı yerden devam edilir.
    if (this.onFailure?.(message, cause)) return
    this.errors.push(message)
    this.setState('failed')
    this.emit('error', message)
  }

  toSession(): PeerSession {
    return {
      peerId: this.id,
      peerName: this.name,
      direction: this.role === 'initiator' ? 'send' : 'receive',
      state: this.state,
      progress: null,
      pairingCode: this.state === 'awaitingConfirmation' ? this.pairingCode : null,
      request: this.state === 'incomingRequest' || this.state === 'awaitingConfirmation' ? this.requestSummary : null,
      errors: this.errors,
      sessionId: this.sessionId,
      reconnectAttempt: this.state === 'reconnecting' ? this.resumeAttempt : null,
    }
  }
}

export class PairingManager extends EventEmitter {
  readonly identity: LocalIdentity
  readonly trustedPeers: TrustedPeerStore
  readonly settings: SettingsStore
  private readonly sessions = new Map<string, PeerConnection>()
  private readonly latestProgress = new Map<string, TransferProgress>()
  private readonly manualServer: Server
  private readonly autoServer: Server
  private readonly log: Logger = log('pairing')
  readonly receiveSessions: ReceiveSessionStore
  readonly sendSessions: SendSessionStore
  /** Bekleyen yeniden bağlanma zamanlayıcıları: peerId -> timer. */
  private readonly resumeTimers = new Map<string, ReturnType<typeof setTimeout>>()
  /** Biten oturumların silinmesi için bekleyen zamanlayıcılar. */
  private readonly reapTimers = new Map<string, ReturnType<typeof setTimeout>>()
  /**
   * Biten bir oturum arayüzde özet gösterilebilsin diye kısa süre tutulur,
   * sonra silinir. Aksi halde her bağlantı (reddedilen, çöken, hatta hello
   * bile göndermeyen) kalıcı olarak birikir: LAN'daki bir betik saniyede
   * yüzlerce kez bağlanıp kapatarak belleği ve arayüzü boğabilir.
   */
  private static readonly SESSION_RETAIN_MS = 5 * 60 * 1000
  private static readonly MAX_SESSIONS = 200

  constructor(userDataDir: string, private readonly discovery: DiscoveryService) {
    super()
    this.identity = new LocalIdentity(userDataDir)
    this.trustedPeers = new TrustedPeerStore(userDataDir)
    this.settings = new SettingsStore(userDataDir)
    this.receiveSessions = new ReceiveSessionStore(userDataDir)
    this.sendSessions = new SendSessionStore(userDataDir)
    // An unhandled 'error' (e.g. EADDRINUSE from a leftover instance) would
    // crash the process; log it instead — the app stays usable as a sender.
    this.autoServer = createServer((socket) => this.handleIncoming(socket, 'auto'))
    this.autoServer.on('error', (err) => this.log.error('listen.auto.failed', err, { port: TRANSFER_CONSTANTS.autoReconnectPort }))
    this.autoServer.listen(TRANSFER_CONSTANTS.autoReconnectPort, () => this.log.info('listen.auto', { port: TRANSFER_CONSTANTS.autoReconnectPort }))
    this.manualServer = createServer((socket) => this.handleIncoming(socket, 'manual'))
    this.manualServer.on('error', (err) => this.log.error('listen.manual.failed', err, { port: TRANSFER_CONSTANTS.controlPort }))
    this.manualServer.listen(TRANSFER_CONSTANTS.controlPort, () => this.log.info('listen.manual', { port: TRANSFER_CONSTANTS.controlPort }))
    this.log.info('manager.ready', {
      identityId: this.identity.id,
      deviceName: this.identity.deviceName,
      controlPort: TRANSFER_CONSTANTS.controlPort,
      autoReconnectPort: TRANSFER_CONSTANTS.autoReconnectPort,
      dataPorts: 'işletim sistemi tarafından atanır (oturum başına)',
      trustedPeers: this.trustedPeers.list().length,
    })
  }

  /** Testler ve teşhis için: dinleyicileri kapatır. */
  shutdown(): void {
    this.log.info('manager.shutdown', { sessions: this.sessions.size })
    for (const timer of this.resumeTimers.values()) clearTimeout(timer)
    this.resumeTimers.clear()
    for (const timer of this.reapTimers.values()) clearTimeout(timer)
    this.reapTimers.clear()
    this.receiveSessions.flush()
    this.sendSessions.flush()
    for (const peer of this.sessions.values()) {
      peer.channels.closeAll()
      peer.control.destroy()
    }
    this.sessions.clear()
    this.autoServer.close()
    this.manualServer.close()
  }

  async startTransfer(params: {
    targetIdentityId: string
    paths: string[]
    apps?: { path: string; includeData: boolean }[]
    conflictPolicy: ConflictPolicy
  }): Promise<{ peerId: string }> {
    const roots = params.paths.map((absolutePath) => ({ absolutePath, namespacePrefix: lastPathSegment(absolutePath) }))
    for (const app of params.apps ?? []) roots.push(...appSendRoots(app.path, app.includeData)) // app bundle (+ its user data if requested) under __apps__/
    // Oturum kaydı: bağlantı koparsa aynı planla kaldığı yerden sürdürülür.
    const record: SendSessionRecord = {
      sessionId: randomUUID(),
      targetIdentityId: params.targetIdentityId,
      roots,
      conflictPolicy: params.conflictPolicy,
      createdAtMs: Date.now(),
      updatedAtMs: Date.now(),
      done: false,
    }
    this.sendSessions.put(record)
    this.sendSessions.flush()
    return this.dialAndSend(record, { summary: transferSummaryFor(params.paths, params.apps ?? []) })
  }

  /**
   * Bir gönderim oturumunu (yeni ya da kaldığı yerden devam eden) başlatır.
   * `peerId` verilirse aynı oturum kimliği korunur — arayüzde tek bir
   * aktarım olarak görünür, yeniden bağlanma bir devam adımıdır.
   */
  private async dialAndSend(
    record: SendSessionRecord,
    options: { summary?: TransferRequestSummary; peerId?: string; attempt?: number } = {},
  ): Promise<{ peerId: string }> {
    const params = { targetIdentityId: record.targetIdentityId, conflictPolicy: record.conflictPolicy }
    const trusted = this.trustedPeers.find(params.targetIdentityId)
    const discovered = this.discovery.list().find((d) => d.identityId === params.targetIdentityId)
    if (!trusted && !discovered) {
      const err = new Error('Cihaz bulunamadı')
      this.log.error('startTransfer.targetUnknown', err, {
        target: params.targetIdentityId,
        knownTrusted: this.trustedPeers.list().map((p) => p.id),
        discovered: this.discovery.list().map((d) => `${d.identityId}@${d.host}:${d.controlPort}`),
      })
      throw err
    }

    // Prefer the live discovery address — a trusted peer's stored host can be
    // stale after a DHCP/network change.
    const host = discovered?.host ?? trusted!.lastKnownHost
    const port = trusted ? (discovered?.controlPort ?? trusted.lastKnownControlPort) + 1 : discovered!.controlPort

    this.log.info('startTransfer.dial', {
      target: params.targetIdentityId,
      host,
      port,
      mode: trusted ? 'auto-reconnect' : 'manual',
      roots: record.roots.length,
      sessionId: record.sessionId,
      attempt: options.attempt ?? 0,
    })
    const socket = createConnection({ host, port })
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', () => resolve())
      socket.once('error', (err) => {
        // ECONNREFUSED = karşı taraf dinlemiyor (uygulama kapalı / yanlış port),
        // EHOSTUNREACH/ETIMEDOUT = ağ yolu yok (farklı VLAN, AP isolation).
        this.log.error('startTransfer.dial.failed', err, { host, port, mode: trusted ? 'auto-reconnect' : 'manual' })
        reject(err)
      })
    })

    const peer = new PeerConnection(options.peerId ?? randomUUID(), 'initiator', socket)
    peer.name = trusted?.name ?? discovered!.name
    peer.pendingIdentityId = params.targetIdentityId
    peer.pendingControlPort = trusted?.lastKnownControlPort ?? discovered!.controlPort
    peer.plan = { roots: record.roots, conflictPolicy: record.conflictPolicy }
    peer.sessionId = record.sessionId
    peer.resumeAttempt = options.attempt ?? 0
    this.sessions.set(peer.id, peer)
    this.wireSessionEvents(peer)

    const decoder = new FrameDecoder()
    socket.on('data', (chunk) => {
      try {
        decoder.push(chunk, (frame) => this.handleFrame(peer, frame, host))
      } catch (err) {
        peer.log.error('frame.decodeFailed', err, { chunkBytes: chunk.length })
        peer.fail(String(err), err) // a malformed frame must not crash the process
      }
    })
    socket.on('error', (err) => peer.fail(String(err), err))

    peer.log.debug('hello.send', { identityId: this.identity.id, deviceName: this.identity.deviceName, reconnect: Boolean(trusted?.reconnectToken) })
    socket.write(
      encodeJsonFrame(MessageType.hello, {
        identityId: this.identity.id,
        deviceName: this.identity.deviceName,
        controlPort: TRANSFER_CONSTANTS.controlPort,
        reconnectToken: trusted?.reconnectToken,
        // Additive wire fields — old peers ignore unknown JSON keys.
        // summary: alıcının kabul ekranı gelenin ne olduğunu söyleyebilsin.
        // sessionId: kopan bir aktarımın kaldığı yerden sürdürülmesini sağlar.
        summary: options.summary,
        sessionId: record.sessionId,
      }),
    )
    return { peerId: peer.id }
  }

  /**
   * Kopan bir gönderimi geri planda yeniden bağlayıp kaldığı yerden sürdürür.
   * Denemeler arası bekleme TRANSFER_CONSTANTS.resumeBackoffMs'ten gelir;
   * liste tükenince oturum kalıcı olarak başarısız sayılır.
   */
  private tryScheduleResume(peer: PeerConnection): boolean {
    if (!peer.sessionId || peer.userCancelled) return false
    const record = this.sendSessions.get(peer.sessionId)
    if (!record || record.done) return false
    if (peer.role !== 'initiator') return false // alıcı tarafta yeniden bağlanmayı gönderici başlatır
    if (!peer.finalized) {
      // Eşleşme hiç tamamlanmadı: karşı taraf reddetti ya da bağlantı daha
      // el sıkışma sırasında düştü. Sürdürülecek bir oturum yok — tekrar
      // denemek kullanıcıyı dakikalarca geri bildirimsiz bırakırdı.
      peer.log.info('resume.skipped', { sessionId: peer.sessionId, reason: 'eşleşme tamamlanmadı' })
      this.sendSessions.remove(peer.sessionId)
      return false
    }
    if (!this.trustedPeers.find(record.targetIdentityId)) {
      // Henüz güven kurulmadan koptu: yeniden bağlanmak kullanıcıdan tekrar
      // kod onayı isterdi. Sessiz devam yalnızca güvenilen eşler için.
      peer.log.info('resume.skipped', { sessionId: peer.sessionId, reason: 'eş henüz güvenilir değil' })
      this.sendSessions.remove(peer.sessionId)
      return false
    }
    const attempt = peer.resumeAttempt + 1
    const backoff = TRANSFER_CONSTANTS.resumeBackoffMs
    if (attempt > backoff.length) {
      this.log.error('resume.exhausted', new Error('yeniden bağlanma denemeleri tükendi'), { sessionId: peer.sessionId, attempts: attempt - 1 })
      this.sendSessions.remove(peer.sessionId)
      return false
    }
    const delay = backoff[attempt - 1]
    peer.resumeAttempt = attempt
    peer.errors = [] // yeniden deneniyor: önceki denemenin hatası kalıcı değil
    peer.transferSettled = false
    peer.setState('reconnecting')
    peer.log.warn('resume.scheduled', { sessionId: peer.sessionId, attempt, delayMs: delay })

    const timer = setTimeout(() => {
      this.resumeTimers.delete(peer.id)
      const current = this.sendSessions.get(record.sessionId)
      if (!current || current.done) return
      void this.dialAndSend(current, { peerId: peer.id, attempt })
        .then(() => peer.log.info('resume.dialed', { sessionId: current.sessionId, attempt }))
        .catch((err) => {
          // Bağlanma da başarısız oldu: aynı oturumu yeniden zamanla.
          peer.log.warn('resume.dialFailed', { sessionId: current.sessionId, attempt }, err)
          const placeholder = this.sessions.get(peer.id) ?? peer
          placeholder.resumeAttempt = attempt
          if (!this.tryScheduleResume(placeholder)) {
            placeholder.errors.push('Yeniden bağlanılamadı')
            placeholder.setState('failed')
            this.emit('error', placeholder.id, 'Yeniden bağlanılamadı')
          }
        })
    }, delay)
    timer.unref?.()
    this.resumeTimers.set(peer.id, timer)
    return true
  }

  confirmPairing(peerId: string, destDir?: string): void {
    this.respondToConfirmation(peerId, true, destDir)
  }

  rejectPairing(peerId: string): void {
    this.respondToConfirmation(peerId, false)
  }

  /** Answers an 'incomingRequest' session (trusted sender with auto-accept off). */
  respondToIncoming(peerId: string, response: { accept: boolean; destDir?: string }): void {
    const peer = this.sessions.get(peerId)
    if (!peer || peer.state !== 'incomingRequest') {
      this.log.warn('respondToIncoming.ignored', { peerId, found: Boolean(peer), state: peer?.state })
      return
    }
    peer.log.info('incoming.answered', { accept: response.accept, destDir: response.destDir ?? null, kind: peer.requestSummary?.kind ?? 'files' })
    if (response.accept) peer.userAccepted = true
    peer.clearConfirmTimer()
    if (!response.accept) {
      peer.fail('Reddedildi') // socket close tells the sender
      return
    }
    void (async () => {
      const dataPorts = await peer.channels.acceptAll()
      // All prep (mkdirs) runs before the ack — beginReceiving attaches the
      // transfer frame handlers synchronously (no await between this ack and
      // the attach); the sender starts streaming the moment it sees the ack.
      const ctx = this.prepareReceive(peer, response.destDir)
      peer.control.write(
        encodeJsonFrame(MessageType.acknowledge, { kind: 'paired', reconnectToken: peer.pendingReconnectToken ?? '', resume: ctx.resume, dataPorts } satisfies PairingMessage),
      )
      void this.beginReceiving(peer, ctx)
    })().catch((err) => peer.fail(String(err), err))
  }

  private respondToConfirmation(peerId: string, accepted: boolean, destDir?: string): void {
    const peer = this.sessions.get(peerId)
    if (!peer || peer.state !== 'awaitingConfirmation' || peer.localConfirmed !== null) {
      this.log.warn('confirm.ignored', { peerId, found: Boolean(peer), state: peer?.state, alreadyAnswered: peer?.localConfirmed !== null })
      return
    }
    peer.log.info('confirm.local', { accepted, destDir: destDir ?? null, kind: peer.requestSummary?.kind ?? 'files' })
    // Manuel eşleşmede kullanıcı kod ekranında ne geldiğini görüp onaylıyor.
    if (accepted) peer.userAccepted = true
    peer.clearConfirmTimer()
    peer.localConfirmed = accepted
    if (destDir) peer.chosenDestDir = destDir // used by tryFinalizePairing for the receive root
    peer.control.write(encodeJsonFrame(MessageType.acknowledge, { kind: 'confirm', accepted } satisfies PairingMessage))
    if (!accepted) {
      peer.fail('Eşleşme reddedildi')
      return
    }
    void this.tryFinalizePairing(peer).catch((err) => peer.fail(String(err), err))
  }

  cancelTransfer(peerId: string): void {
    const peer = this.sessions.get(peerId)
    if (!peer) {
      this.log.warn('cancel.unknownPeer', { peerId })
      return
    }
    peer.log.warn('cancel.local', { state: peer.state, sessionId: peer.sessionId })
    peer.userCancelled = true
    const timer = this.resumeTimers.get(peer.id)
    if (timer) {
      clearTimeout(timer)
      this.resumeTimers.delete(peer.id)
    }
    if (peer.sessionId) {
      this.sendSessions.remove(peer.sessionId)
      this.receiveSessions.discard(peer.sessionId)
    }
    peer.transfer.cancel() // stops the send loop at the next chunk/entry boundary
    peer.control.write(encodeFrame(MessageType.cancel, Buffer.alloc(0)))
    peer.errors.push('İptal edildi')
    peer.setState('failed')
    peer.emit('error', 'İptal edildi')
    peer.control.end() // graceful FIN so the queued cancel frame still flushes — fail()'s destroy() would drop it
    peer.channels.closeAll()
    this.sessions.delete(peerId)
  }

  listSessions(): PeerSession[] {
    return [...this.sessions.values()].map((peer) => ({ ...peer.toSession(), progress: this.latestProgress.get(peer.id) ?? null }))
  }

  listTrustedPeers(): TrustedPeer[] {
    return this.trustedPeers.list()
  }

  forgetTrustedPeer(peerId: string): void {
    this.trustedPeers.remove(peerId)
  }

  private handleIncoming(socket: Socket, mode: 'manual' | 'auto'): void {
    this.log.info('incoming', { mode, remote: socket.remoteAddress, remotePort: socket.remotePort })
    const peer = new PeerConnection(randomUUID(), 'responder', socket)
    this.sessions.set(peer.id, peer)
    this.wireSessionEvents(peer)

    const decoder = new FrameDecoder()
    socket.on('data', (chunk) => {
      try {
        decoder.push(chunk, (frame) => this.handleFrame(peer, frame, socket.remoteAddress ?? '', mode))
      } catch (err) {
        peer.log.error('frame.decodeFailed', err, { chunkBytes: chunk.length })
        peer.fail(String(err), err) // a malformed frame must not crash the process
      }
    })
    socket.on('error', (err) => peer.fail(String(err), err))
  }

  private handleFrame(peer: PeerConnection, frame: Frame, host: string, mode?: 'manual' | 'auto'): void {
    if (frame.type === MessageType.hello) {
      const hello = JSON.parse(frame.payload.toString('utf8')) as {
        identityId: string
        deviceName: string
        controlPort: number
        reconnectToken?: string
        summary?: unknown
        sessionId?: string
      }
      peer.name = hello.deviceName
      peer.sessionId = typeof hello.sessionId === 'string' ? hello.sessionId : null
      peer.requestSummary = parseRequestSummary(hello.summary)
      const trusted = this.trustedPeers.find(hello.identityId)
      peer.log.info('hello.recv', {
        mode: mode ?? 'initiator-ack',
        identityId: hello.identityId,
        deviceName: hello.deviceName,
        controlPort: hello.controlPort,
        trusted: Boolean(trusted),
        hasToken: Boolean(hello.reconnectToken),
        summary: peer.requestSummary,
        sessionId: peer.sessionId,
        knownSession: peer.sessionId ? Boolean(this.receiveSessions.get(peer.sessionId)) : false,
      })

      if (mode === 'auto') {
        if (trusted && hello.reconnectToken && trusted.reconnectToken === hello.reconnectToken) {
          this.trustedPeers.upsert({ ...trusted, lastKnownHost: host })
          // Uygulama aktarımı sistem konumlarına yazar: otomatik kabul açık
          // olsa bile kullanıcıya sorulur.
          const claimsApps = peer.requestSummary?.kind === 'apps'
          if (this.settings.get().autoAccept && !claimsApps) {
            void (async () => {
              const dataPorts = await peer.channels.acceptAll()
              // All prep (mkdirs) runs before this ack — beginReceiving attaches
              // the transfer frame handlers synchronously (no await between the
              // ack and the attach); the sender starts streaming the moment it
              // sees the ack.
              const ctx = this.prepareReceive(peer)
              peer.control.write(
                encodeJsonFrame(MessageType.acknowledge, { kind: 'paired', reconnectToken: trusted.reconnectToken, resume: ctx.resume, dataPorts } satisfies PairingMessage),
              )
              void this.beginReceiving(peer, ctx)
            })().catch((err) => peer.fail(String(err)))
          } else if (peer.sessionId && this.receiveSessions.get(peer.sessionId) && !claimsApps) {
            // Sürdürülen oturum: kullanıcı bu aktarımı ilk turda zaten
            // onayladı, kopma yüzünden tekrar sorulmaz.
            peer.log.info('resume.autoAccepted', { sessionId: peer.sessionId })
            void (async () => {
              const dataPorts = await peer.channels.acceptAll()
              const ctx = this.prepareReceive(peer)
              peer.control.write(
                encodeJsonFrame(MessageType.acknowledge, { kind: 'paired', reconnectToken: trusted.reconnectToken, resume: ctx.resume, dataPorts } satisfies PairingMessage),
              )
              void this.beginReceiving(peer, ctx)
            })().catch((err) => peer.fail(String(err), err))
          } else {
            // Auto-accept off: hold the ack (and acceptAll) until the local
            // user answers via respondToIncoming.
            peer.pendingReconnectToken = trusted.reconnectToken
            peer.setState('incomingRequest')
            peer.armConfirmTimer()
          }
        } else {
          // Otomatik yeniden bağlanmanın en sık kırıldığı yer: eşleşme
          // kaydı silinmiş ya da token değişmiş. Hangisi olduğu ayırt edilir.
          peer.log.error('auto.rejected', new Error('unknown or invalid device'), {
            identityId: hello.identityId,
            knownPeer: Boolean(trusted),
            tokenPresent: Boolean(hello.reconnectToken),
            tokenMatches: Boolean(trusted && hello.reconnectToken && trusted.reconnectToken === hello.reconnectToken),
          })
          peer.fail('Bilinmeyen veya geçersiz cihaz')
        }
        return
      }
      if (mode === 'manual') {
        peer.pairingCode = generateConnectionCode()
        peer.log.info('manual.codeIssued', { code: peer.pairingCode })
        peer.setState('awaitingConfirmation')
        peer.armConfirmTimer()
        peer.control.write(encodeJsonFrame(MessageType.acknowledge, { kind: 'code', code: peer.pairingCode } satisfies PairingMessage))
        peer.pendingIdentityId = hello.identityId
        peer.pendingControlPort = hello.controlPort
      }
      return
    }

    if (frame.type === MessageType.cancel) {
      // Receiver asked us to stop mid-send. (Receive-side cancel is handled
      // inside TransferService.receive, which sees the same control frames.)
      if (peer.state === 'sending') {
        peer.transfer.cancel()
        peer.fail('İptal edildi')
      }
      return
    }

    if (frame.type !== MessageType.acknowledge) return
    const msg = JSON.parse(frame.payload.toString('utf8')) as PairingMessage

    if (msg.kind === 'code') {
      peer.log.info('manual.codeReceived', { code: msg.code })
      peer.pairingCode = msg.code
      peer.setState('awaitingConfirmation')
      peer.armConfirmTimer()
      return
    }
    if (msg.kind === 'confirm') {
      peer.log.info('confirm.remote', { accepted: msg.accepted, localConfirmed: peer.localConfirmed })
      peer.remoteConfirmed = msg.accepted
      if (!msg.accepted) {
        peer.fail('Karşı taraf reddetti')
        return
      }
      void this.tryFinalizePairing(peer).catch((err) => peer.fail(String(err), err))
      return
    }
    if (msg.kind === 'paired') {
      if (peer.finalized) return
      peer.resume = msg.resume ?? null
      // Alan yoksa (eski eş) eski sabit port şemasına düş.
      peer.dataPorts = msg.dataPorts ?? fallbackDataPorts(peer.pendingControlPort ?? TRANSFER_CONSTANTS.controlPort)
      peer.log.info('paired', {
        host,
        controlPort: peer.pendingControlPort,
        sessionId: peer.sessionId,
        resumeFiles: msg.resume?.files.length ?? 0,
        resumeDone: msg.resume?.files.filter((f) => f.done).length ?? 0,
        dataPorts: peer.dataPorts,
        dataPortsFromPeer: Array.isArray(msg.dataPorts),
      })
      peer.finalized = true
      peer.clearConfirmTimer()
      const identityId = peer.pendingIdentityId ?? ''
      this.trustedPeers.upsert({
        id: identityId,
        name: peer.name,
        lastKnownHost: host,
        lastKnownControlPort: peer.pendingControlPort ?? TRANSFER_CONSTANTS.controlPort,
        reconnectToken: msg.reconnectToken,
        pairedAtMs: Date.now(),
      })
      peer.setState('sending')
      void this.runSend(peer, host)
    }
  }

  /** Responder-side: once both this device's user and the remote user confirmed the code, finalize trust and start receiving. */
  private async tryFinalizePairing(peer: PeerConnection): Promise<void> {
    if (peer.localConfirmed !== true || peer.remoteConfirmed !== true) return
    if (peer.role === 'initiator') return // initiator waits for the 'paired' message instead
    if (peer.finalized) return
    peer.finalized = true
    peer.clearConfirmTimer()

    const identityId = peer.pendingIdentityId ?? ''
    const reconnectToken = randomUUID()
    this.trustedPeers.upsert({
      id: identityId,
      name: peer.name,
      lastKnownHost: peer.control.remoteAddress ?? '',
      lastKnownControlPort: peer.pendingControlPort ?? TRANSFER_CONSTANTS.controlPort,
      reconnectToken,
      pairedAtMs: Date.now(),
    })
    const dataPorts = await peer.channels.acceptAll()
    // All prep (mkdirs) runs before this ack — beginReceiving attaches the
    // transfer frame handlers synchronously (no await between the ack and the
    // attach); the sender starts streaming the moment it sees the ack.
    const ctx = this.prepareReceive(peer, peer.chosenDestDir ?? undefined)
    peer.control.write(encodeJsonFrame(MessageType.acknowledge, { kind: 'paired', reconnectToken, resume: ctx.resume, dataPorts } satisfies PairingMessage))
    void this.beginReceiving(peer, ctx)
  }

  /**
   * Synchronous (mkdirSync-based) receive prep — MUST run before the 'paired'
   * ack write so no await sits between the ack and transfer.receive()
   * attaching its handlers. destDir (explicitly picked by the user) is used
   * directly, without a per-sender subfolder.
   */
  private prepareReceive(peer: PeerConnection, destDir?: string): { receiveRoot: string; appsMap: AppsDestMap | null; resume?: ResumeState; journal: ReceiveJournal } {
    // Sürdürülen bir oturumda hedef kök İLK turdakiyle aynı olmalı; aksi
    // halde yarım dosyalar başka bir dizinde kalır ve devam edilemez.
    const existing = peer.sessionId ? this.receiveSessions.get(peer.sessionId) : undefined
    let receiveRoot: string
    if (existing) {
      receiveRoot = existing.receiveRoot
      mkdirSync(receiveRoot, { recursive: true })
    } else if (destDir) {
      mkdirSync(destDir, { recursive: true })
      receiveRoot = destDir
    } else {
      receiveRoot = resolveReceiveRoot(this.settings.get(), peer.name)
    }
    // __apps__ mapping is active only for accepted apps sessions on macOS;
    // everywhere else those paths fall through into the normal receive root.
    // __apps__ eşlemesi yalnızca (a) macOS'ta, (b) gönderen uygulama aktarımı
    // beyan ettiyse VE (c) kullanıcı bu oturumu açıkça onayladıysa etkin olur.
    // (c) olmadan, güvenilen bir eş (ya da token'ı ele geçiren biri) hiç soru
    // sorulmadan /Applications ve ~/Library altına yazabilirdi.
    const claimsApps = peer.requestSummary?.kind === 'apps'
    const appsMap = process.platform === 'darwin' && claimsApps && peer.userAccepted ? buildAppsDestMap() : null
    if (claimsApps && !appsMap) {
      this.log.warn('apps.mappingDenied', {
        platform: process.platform,
        userAccepted: peer.userAccepted,
        reason: process.platform !== 'darwin' ? 'yalnızca macOS' : 'kullanıcı onayı yok',
      })
    }

    if (!peer.sessionId) return { receiveRoot, appsMap, journal: NO_JOURNAL }

    const record: ReceiveSessionRecord = existing ?? {
      sessionId: peer.sessionId,
      peerIdentityId: peer.pendingIdentityId ?? '',
      peerName: peer.name,
      receiveRoot,
      updatedAtMs: Date.now(),
      files: {},
    }
    // Günlükteki devam noktalarını diskteki gerçek parça dosyasıyla
    // sınırla: süreç aniden öldüyse günlük ileride kalmış olabilir.
    const resume: ResumeState = { sessionId: record.sessionId, files: [] }
    for (const [relativePath, file] of Object.entries(record.files)) {
      if (file.done) {
        resume.files.push({ relativePath, committed: file.size, done: true })
        continue
      }
      const partSize = safeFileSize(`${file.destPath}${TRANSFER_CONSTANTS.partSuffix}`)
      const committed = Math.min(file.committed, partSize)
      file.committed = committed
      resume.files.push({ relativePath, committed, done: false })
    }
    this.receiveSessions.put(record)
    if (existing) {
      this.log.info('resume.offered', {
        sessionId: record.sessionId,
        files: resume.files.length,
        done: resume.files.filter((f) => f.done).length,
        resumedBytes: resume.files.reduce((sum, f) => sum + (f.done ? 0 : f.committed), 0),
      })
    }
    return { receiveRoot, appsMap, resume, journal: this.makeJournal(record) }
  }

  /** ReceiveSessionStore'u TransferService'in beklediği günlük arayüzüne bağlar. */
  private makeJournal(record: ReceiveSessionRecord): ReceiveJournal {
    const store = this.receiveSessions
    return {
      resumable: true,
      begin(relativePath, size, destPath) {
        const prev = record.files[relativePath]
        record.files[relativePath] = { size, committed: prev?.done ? size : (prev?.committed ?? 0), done: prev?.done ?? false, destPath }
        store.put(record)
      },
      progress(relativePath, committed) {
        const file = record.files[relativePath]
        if (!file || file.done || file.committed === committed) return
        file.committed = committed
        store.put(record) // gecikmeli yazım: sıcak yolda diske inmez
      },
      complete(relativePath) {
        const file = record.files[relativePath]
        if (!file) return
        file.done = true
        file.committed = file.size
        store.put(record)
      },
      flush() {
        store.flush()
      },
      finish() {
        store.remove(record.sessionId)
      },
      cancel() {
        store.discard(record.sessionId)
      },
    }
  }

  private async beginReceiving(peer: PeerConnection, ctx: { receiveRoot: string; appsMap: AppsDestMap | null; journal: ReceiveJournal }): Promise<void> {
    peer.setState('receiving')
    peer.log.info('receive.start', { receiveRoot: ctx.receiveRoot, appsMapped: ctx.appsMap !== null })
    try {
      // INVARIANT: everything from the 'paired' ack up to transfer.receive()
      // attaching the control 'data' listener + channel frame handler runs
      // synchronously (prepareReceive already made the dirs). Any await
      // inserted here would silently drop the sender's first frames.
      const summary = await peer.transfer.receive(peer.control, peer.channels, ctx.receiveRoot, ConflictPolicy.replace, ctx.appsMap, ctx.journal)
      peer.transferSettled = true
      this.emit('complete', peer.id, summary)
      peer.errors = summary.errors
      peer.log.info('receive.finished', { ...summary, ok: summary.errors.length === 0 })
      peer.setState(peer.state === 'failed' ? 'failed' : 'closed')
    } catch (err) {
      peer.fail(String(err), err)
    } finally {
      peer.channels.closeAll()
    }
  }

  private async runSend(peer: PeerConnection, host: string): Promise<void> {
    if (!peer.plan) return
    peer.log.info('send.start', { host, dataPorts: peer.dataPorts, roots: peer.plan.roots.length })
    try {
      await peer.channels.connectAll(host, peer.dataPorts ?? fallbackDataPorts(peer.pendingControlPort ?? TRANSFER_CONSTANTS.controlPort))
      const summary = await peer.transfer.send(peer.control, peer.channels, peer.plan, peer.resume)
      if (peer.state === 'reconnecting') {
        // Kopma zaten fark edildi ve yeniden bağlanma sıraya alındı; bu geç
        // gelen kısmi sonuç oturumu 'tamamlandı' gösteremez.
        peer.log.info('send.partialIgnored', { sessionId: peer.sessionId, bytes: summary.bytesTransferred, attempt: peer.resumeAttempt })
        return
      }
      peer.transferSettled = true
      // Oturum tamamlandı: kayıt ve yarım dosya kalmadı.
      if (peer.sessionId && summary.errors.length === 0) {
        const record = this.sendSessions.get(peer.sessionId)
        if (record) {
          record.done = true
          this.sendSessions.put(record)
          this.sendSessions.remove(peer.sessionId)
        }
      }
      this.emit('complete', peer.id, summary)
      peer.errors = summary.errors
      peer.log.info('send.finished', { ...summary, ok: summary.errors.length === 0, sessionId: peer.sessionId, attempt: peer.resumeAttempt })
      peer.setState(peer.state === 'failed' ? 'failed' : 'closed')
    } catch (err) {
      peer.fail(String(err), err)
    } finally {
      peer.channels.closeAll()
    }
  }

  /** Oturum terminal duruma geldiğinde gecikmeli silme planlar. */
  private scheduleReap(peer: PeerConnection): void {
    if (peer.state !== 'closed' && peer.state !== 'failed') return
    if (this.resumeTimers.has(peer.id)) return // yeniden bağlanma sırada
    if (this.reapTimers.has(peer.id)) return
    const timer = setTimeout(() => {
      this.reapTimers.delete(peer.id)
      if (this.resumeTimers.has(peer.id)) return
      const current = this.sessions.get(peer.id)
      if (!current || (current.state !== 'closed' && current.state !== 'failed')) return
      this.sessions.delete(peer.id)
      this.latestProgress.delete(peer.id)
      this.emit('sessionsChanged', this.listSessions())
    }, PairingManager.SESSION_RETAIN_MS)
    timer.unref?.()
    this.reapTimers.set(peer.id, timer)

    // Sert üst sınır: kötü niyetli bir bağlantı seli beklemeden temizlenir.
    if (this.sessions.size > PairingManager.MAX_SESSIONS) {
      const terminal = [...this.sessions.entries()].filter(([id, x]) => (x.state === 'closed' || x.state === 'failed') && !this.resumeTimers.has(id))
      const excess = this.sessions.size - PairingManager.MAX_SESSIONS
      for (const [id] of terminal.slice(0, excess)) {
        this.sessions.delete(id)
        this.latestProgress.delete(id)
        const t = this.reapTimers.get(id)
        if (t) {
          clearTimeout(t)
          this.reapTimers.delete(id)
        }
      }
      if (excess > 0) this.log.warn('sessions.trimmed', { removed: Math.min(excess, terminal.length), remaining: this.sessions.size })
    }
  }

  private wireSessionEvents(peer: PeerConnection): void {
    peer.onFailure = () => this.tryScheduleResume(peer)
    peer.on('changed', () => {
      this.scheduleReap(peer)
      this.emit('sessionsChanged', this.listSessions())
    })
    peer.on('progress', (progress: TransferProgress) => {
      this.latestProgress.set(peer.id, progress)
      this.emit('sessionsChanged', this.listSessions())
    })
    // 'error' yalnızca fail() yeniden bağlanmaya çeviremediğinde yayılır.
    peer.on('error', (message: string) => this.emit('error', peer.id, message))
  }
}

/** Hello-payload summary describing the transfer (apps first, first 4 basenames). */
function transferSummaryFor(paths: string[], apps: { path: string; includeData: boolean }[]): TransferRequestSummary {
  const appPaths = apps.map((a) => a.path)
  return {
    items: paths.length + appPaths.length,
    names: [...appPaths, ...paths].slice(0, 4).map(lastPathSegment),
    kind: appPaths.length > 0 ? 'apps' : 'files',
  }
}

/** hello.summary is optional on the wire (old/mobile peers omit it) — validate the shape before trusting it. */
function parseRequestSummary(summary: unknown): TransferRequestSummary | null {
  if (!summary || typeof summary !== 'object') return null
  const s = summary as { items?: unknown; names?: unknown; kind?: unknown }
  if (typeof s.items !== 'number' || !Array.isArray(s.names)) return null
  return {
    items: s.items,
    names: s.names.filter((n): n is string => typeof n === 'string').slice(0, 4),
    kind: s.kind === 'apps' ? 'apps' : 'files',
  }
}

/** Yoksa 0 döndürür — parça dosyasının diskteki gerçek uzunluğu. */
function safeFileSize(path: string): number {
  try {
    return statSync(path).size
  } catch {
    return 0
  }
}

function lastPathSegment(p: string): string {
  const normalized = p.replace(/\\/g, '/').replace(/\/+$/, '')
  const idx = normalized.lastIndexOf('/')
  return idx >= 0 ? normalized.slice(idx + 1) : normalized
}
