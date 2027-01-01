// Mirrors ../../../electron/pairing.ts. Same wire protocol (manual port
// 47100 always listening for a not-yet-trusted device + mutual code
// confirm; auto-reconnect port 47101 for already-trusted peers) — a phone
// running this talks to the desktop app transparently. QR pairing doesn't
// change this protocol at all: scanning a QR just seeds the discovered-
// devices list with a host/port/identity the normal flow then connects to.

import { EventEmitter } from 'events'
import { v4 as uuidv4 } from 'uuid'
import TcpSocket from 'react-native-tcp-socket'
import type Socket from 'react-native-tcp-socket/lib/types/Socket'
import type Server from 'react-native-tcp-socket/lib/types/Server'
import { Buffer } from 'buffer'
import {
  ConflictPolicy,
  MessageType,
  TRANSFER_CONSTANTS,
  type PeerSession,
  type PeerState,
  type SendPlan,
  type TransferProgress,
  type TrustedPeer,
  type ResumeState,
  type ReceiveSessionRecord,
  type SendSessionRecord,
} from '../shared/types'
import { log, type Logger } from '../shared/logger'
import { encodeFrame, encodeJsonFrame, FrameDecoder, type Frame } from './protocol'
import { LocalIdentity, TrustedPeerStore, generateConnectionCode } from './identity'
import { DataChannelPool, fallbackDataPorts } from './dataChannels'
import { TransferService, NO_JOURNAL, type ReceiveJournal } from './transfer'
import { ReceiveSessionStore, SendSessionStore } from './sessions'
import RNFetchBlob from 'react-native-blob-util'
import { receiveRootFor } from './fileSystem'
import type { DiscoveryService } from './discovery'

type PairingMessage =
  | { kind: 'code'; code: string }
  | { kind: 'confirm'; accepted: boolean }
  // resume: eklemeli alan — desteklemeyen eşler yok sayar ve baştan gönderir.
  // dataPorts: alıcının bu oturum için işletim sisteminden aldığı gerçek
  // veri kanalı portları; alan yoksa gönderici eski sabit portlara düşer.
  | { kind: 'paired'; reconnectToken: string; resume?: ResumeState; dataPorts?: number[] }

class PeerConnection extends EventEmitter {
  state: PeerState = 'connecting'
  name = ''
  pairingCode: string | null = null
  localConfirmed: boolean | null = null
  remoteConfirmed: boolean | null = null
  plan: SendPlan | null = null
  pendingIdentityId: string | null = null
  pendingControlPort: number | null = null
  finalized = false
  /** Aktarım özeti alındı mı — kontrol soketinin kapanışı temiz mi, kopma mı ayırt eder. */
  transferSettled = false
  /** Kaldığı yerden devam için oturum kimliği. */
  sessionId: string | null = null
  /** Alıcının bildirdiği devam noktaları ('paired' ack'inden). */
  resume: ResumeState | null = null
  /** Alıcının bildirdiği veri kanalı portları ('paired' ack'inden). */
  dataPorts: number[] | null = null
  resumeAttempt = 0
  userCancelled = false
  /** Yönetici takar; true dönerse kopma kalıcı hata değil, yeniden bağlanılacak. */
  onFailure: ((message: string, cause?: unknown) => boolean) | null = null
  confirmTimer: ReturnType<typeof setTimeout> | null = null
  errors: string[] = []
  durationMs: number | null = null
  readonly channels: DataChannelPool
  readonly transfer: TransferService
  readonly log: Logger

  constructor(readonly id: string, readonly role: 'initiator' | 'responder', readonly control: Socket) {
    super()
    // Kısa korelasyon kimliği: bu oturumun tüm log satırları aynı sid ile etiketlenir.
    const sid = id.slice(0, 8)
    this.log = log('pairing', sid)
    this.channels = new DataChannelPool(sid)
    this.transfer = new TransferService(sid)
    this.log.info('peer.created', { role, remote: control.remoteAddress ?? null })
    this.transfer.on('progress', (p: TransferProgress) => this.emit('progress', p))
    control.on('close', () => {
      this.log.debug('control.close', { state: this.state, finalized: this.finalized })
      // Yeniden bağlanma sırada: geç gelen 'close' oturumu bitmiş gösteremez.
      if (this.state === 'reconnecting') return
      // a socket that dies before pairing finalizes is a failure, not a clean close —
      // otherwise a refused/misrouted connection shows up as a successful session
      if (this.state === 'connecting' || this.state === 'awaitingConfirmation') this.fail('Bağlantı kurulamadı')
      // (aşağıdaki 'sending' dalı kopmayı yeniden bağlanmaya çevirir)
      // Aktarım sürerken kopan kontrol soketi temiz bir bitiş değildir:
      // döngüyü durdur, oturumu başarısız işaretle.
      else if (this.state === 'sending' && !this.transferSettled) {
        this.transfer.cancel()
        this.fail('Bağlantı aktarım sırasında koptu')
      } else this.setState(this.state === 'failed' ? 'failed' : 'closed')
    })
  }

  setState(state: PeerState): void {
    if (state !== this.state) this.log.info('state', { from: this.state, to: state })
    this.state = state
    this.emit('changed')
  }

  clearConfirmTimer(): void {
    if (this.confirmTimer) clearTimeout(this.confirmTimer)
    this.confirmTimer = null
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
      errors: this.errors,
      durationMs: this.durationMs,
      sessionId: this.sessionId,
      reconnectAttempt: this.state === 'reconnecting' ? this.resumeAttempt : null,
    }
  }
}

export class PairingManager extends EventEmitter {
  readonly identity = new LocalIdentity()
  readonly trustedPeers = new TrustedPeerStore()
  private readonly sessions = new Map<string, PeerConnection>()
  private readonly latestProgress = new Map<string, TransferProgress>()
  private manualServer: Server | null = null
  private autoServer: Server | null = null
  private readonly log: Logger = log('pairing')
  readonly receiveSessions = new ReceiveSessionStore()
  readonly sendSessions = new SendSessionStore()
  private readonly resumeTimers = new Map<string, ReturnType<typeof setTimeout>>()

  constructor(private readonly discovery: DiscoveryService) {
    super()
  }

  async init(): Promise<void> {
    await this.identity.load()
    await this.trustedPeers.load()
    await this.receiveSessions.load()
    await this.sendSessions.load()
    this.autoServer = TcpSocket.createServer((socket) => this.handleIncoming(socket, 'auto'))
    // EADDRINUSE etc. — unhandled 'error' throws and crashes the app.
    // Mobilde ayrıca uygulama arka plandan döndüğünde soket kapanmış olabilir.
    this.autoServer.on('error', (err: unknown) => this.log.error('listen.auto.failed', err, { port: TRANSFER_CONSTANTS.autoReconnectPort }))
    this.autoServer.listen({ port: TRANSFER_CONSTANTS.autoReconnectPort }, () => this.log.info('listen.auto', { port: TRANSFER_CONSTANTS.autoReconnectPort }))
    this.manualServer = TcpSocket.createServer((socket) => this.handleIncoming(socket, 'manual'))
    this.manualServer.on('error', (err: unknown) => this.log.error('listen.manual.failed', err, { port: TRANSFER_CONSTANTS.controlPort }))
    this.manualServer.listen({ port: TRANSFER_CONSTANTS.controlPort }, () => this.log.info('listen.manual', { port: TRANSFER_CONSTANTS.controlPort }))
    this.log.info('manager.ready', {
      identityId: this.identity.id,
      deviceName: this.identity.deviceName,
      controlPort: TRANSFER_CONSTANTS.controlPort,
      autoReconnectPort: TRANSFER_CONSTANTS.autoReconnectPort,
      dataPorts: 'işletim sistemi tarafından atanır (oturum başına)',
      trustedPeers: this.trustedPeers.list().length,
    })
  }

  /** Dinleyicileri ve açık oturumları kapatır (testler ve ağ değişiminde temiz başlangıç). */
  shutdown(): void {
    this.log.info('manager.shutdown', { sessions: this.sessions.size })
    for (const timer of this.resumeTimers.values()) clearTimeout(timer)
    this.resumeTimers.clear()
    void this.receiveSessions.flush()
    void this.sendSessions.flush()
    for (const peer of this.sessions.values()) {
      peer.channels.closeAll()
      peer.control.destroy()
    }
    this.sessions.clear()
    this.autoServer?.close()
    this.manualServer?.close()
    this.autoServer = null
    this.manualServer = null
  }

  async startTransfer(params: { targetIdentityId: string; paths: string[]; conflictPolicy: ConflictPolicy }): Promise<{ peerId: string }> {
    const record: SendSessionRecord = {
      sessionId: uuidv4(),
      targetIdentityId: params.targetIdentityId,
      roots: params.paths.map((absolutePath) => ({ absolutePath, namespacePrefix: lastPathSegment(absolutePath) })),
      conflictPolicy: params.conflictPolicy,
      createdAtMs: Date.now(),
      updatedAtMs: Date.now(),
      done: false,
    }
    this.sendSessions.put(record)
    await this.sendSessions.flush()
    return this.dialAndSend(record, { names: params.paths.slice(0, 4).map(lastPathSegment), items: params.paths.length })
  }

  /** Yeni ya da kaldığı yerden devam eden bir gönderim oturumunu başlatır. */
  private async dialAndSend(
    record: SendSessionRecord,
    options: { names?: string[]; items?: number; peerId?: string; attempt?: number } = {},
  ): Promise<{ peerId: string }> {
    const params = { targetIdentityId: record.targetIdentityId }
    const trusted = this.trustedPeers.find(params.targetIdentityId)
    const discovered = this.discovery.list().find((d) => d.identityId === params.targetIdentityId)
    if (!trusted && !discovered) {
      const err = new Error('Cihaz bulunamadı')
      this.log.error('startTransfer.targetUnknown', err, {
        target: params.targetIdentityId,
        knownTrusted: this.trustedPeers.list().map((pp) => pp.id),
        discovered: this.discovery.list().map((d) => `${d.identityId}@${d.host}:${d.controlPort}`),
      })
      throw err
    }

    const host = discovered?.host ?? trusted!.lastKnownHost
    const port = discovered ? (trusted ? discovered.controlPort + 1 : discovered.controlPort) : trusted!.lastKnownControlPort + 1

    this.log.info('startTransfer.dial', {
      target: params.targetIdentityId,
      host,
      port,
      mode: trusted ? 'auto-reconnect' : 'manual',
      roots: record.roots.length,
      sessionId: record.sessionId,
      attempt: options.attempt ?? 0,
    })
    const socket = TcpSocket.createConnection({ host, port }, () => {})
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve)
      socket.once('error', (err: unknown) => {
        // ECONNREFUSED = karşı uygulama kapalı; ETIMEDOUT/EHOSTUNREACH =
        // ağ yolu yok (misafir Wi-Fi / AP isolation / farklı alt ağ).
        this.log.error('startTransfer.dial.failed', err, { host, port })
        reject(err)
      })
    })

    const peer = new PeerConnection(options.peerId ?? uuidv4(), 'initiator', socket)
    peer.name = trusted?.name ?? discovered!.name
    peer.pendingIdentityId = params.targetIdentityId
    peer.pendingControlPort = discovered?.controlPort ?? trusted!.lastKnownControlPort
    peer.plan = { roots: record.roots, conflictPolicy: record.conflictPolicy }
    peer.sessionId = record.sessionId
    peer.resumeAttempt = options.attempt ?? 0
    this.sessions.set(peer.id, peer)
    this.wireSessionEvents(peer)

    const decoder = new FrameDecoder()
    socket.on('data', (chunk) => decoder.push(toBuffer(chunk), (frame) => this.handleFrame(peer, frame, host)))
    socket.on('error', (err) => peer.fail(String(err), err))

    socket.write(
      encodeJsonFrame(MessageType.hello, {
        identityId: this.identity.id,
        deviceName: this.identity.deviceName,
        controlPort: TRANSFER_CONSTANTS.controlPort,
        reconnectToken: trusted?.reconnectToken,
        // additive: lets the desktop receiver's accept prompt describe the incoming transfer
        summary: { items: options.items ?? record.roots.length, names: options.names ?? record.roots.slice(0, 4).map((r) => r.namespacePrefix), kind: 'files' },
        // additive: kopan aktarımın kaldığı yerden sürdürülmesini sağlar
        sessionId: record.sessionId,
      }),
    )
    return { peerId: peer.id }
  }

  /** Kopan bir gönderimi arka planda yeniden bağlayıp kaldığı yerden sürdürür. */
  private tryScheduleResume(peer: PeerConnection): boolean {
    if (!peer.sessionId || peer.userCancelled || peer.role !== 'initiator') return false
    const record = this.sendSessions.get(peer.sessionId)
    if (!record || record.done) return false
    if (!peer.finalized) {
      // Eşleşme hiç tamamlanmadı: karşı taraf reddetti ya da bağlantı daha
      // el sıkışma sırasında düştü. Sürdürülecek bir oturum yok.
      peer.log.info('resume.skipped', { sessionId: peer.sessionId, reason: 'eşleşme tamamlanmadı' })
      this.sendSessions.remove(peer.sessionId)
      return false
    }
    if (!this.trustedPeers.find(record.targetIdentityId)) {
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
    peer.resumeAttempt = attempt
    peer.errors = []
    peer.transferSettled = false
    peer.setState('reconnecting')
    peer.log.warn('resume.scheduled', { sessionId: peer.sessionId, attempt, delayMs: backoff[attempt - 1] })
    const timer = setTimeout(() => {
      this.resumeTimers.delete(peer.id)
      const current = this.sendSessions.get(record.sessionId)
      if (!current || current.done) return
      void this.dialAndSend(current, { peerId: peer.id, attempt }).catch((err) => {
        peer.log.warn('resume.dialFailed', { sessionId: current.sessionId, attempt }, err)
        const placeholder = this.sessions.get(peer.id) ?? peer
        placeholder.resumeAttempt = attempt
        if (!this.tryScheduleResume(placeholder)) {
          placeholder.errors.push('Yeniden bağlanılamadı')
          placeholder.setState('failed')
          this.emit('error', placeholder.id, 'Yeniden bağlanılamadı')
        }
      })
    }, backoff[attempt - 1])
    this.resumeTimers.set(peer.id, timer)
    return true
  }

  confirmPairing(peerId: string): void {
    this.respondToConfirmation(peerId, true)
  }

  rejectPairing(peerId: string): void {
    this.respondToConfirmation(peerId, false)
  }

  private respondToConfirmation(peerId: string, accepted: boolean): void {
    const peer = this.sessions.get(peerId)
    if (!peer || peer.state !== 'awaitingConfirmation' || peer.localConfirmed !== null) {
      this.log.warn('confirm.ignored', { peerId, found: Boolean(peer), state: peer?.state })
      return
    }
    peer.log.info('confirm.local', { accepted })
    peer.localConfirmed = accepted
    peer.clearConfirmTimer()
    peer.control.write(encodeJsonFrame(MessageType.acknowledge, { kind: 'confirm', accepted } satisfies PairingMessage))
    if (!accepted) {
      peer.fail('Eşleşme reddedildi')
      return
    }
    this.tryFinalizePairing(peer).catch((err) => peer.fail(String(err), err))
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
      void this.receiveSessions.discard(peer.sessionId)
    }
    peer.transfer.cancel()
    peer.control.write(encodeFrame(MessageType.cancel, Buffer.alloc(0)))
    // session stays in the map so the Summary screen can still show it as failed
    peer.fail('İptal edildi')
  }

  listSessions(): PeerSession[] {
    return [...this.sessions.values()].map((peer) => ({ ...peer.toSession(), progress: this.latestProgress.get(peer.id) ?? null }))
  }

  listTrustedPeers(): TrustedPeer[] {
    return this.trustedPeers.list()
  }

  async forgetTrustedPeer(peerId: string): Promise<void> {
    await this.trustedPeers.remove(peerId)
  }

  private handleIncoming(socket: Socket, mode: 'manual' | 'auto'): void {
    this.log.info('incoming', { mode, remote: socket.remoteAddress })
    const peer = new PeerConnection(uuidv4(), 'responder', socket)
    this.sessions.set(peer.id, peer)
    this.wireSessionEvents(peer)

    const decoder = new FrameDecoder()
    socket.on('data', (chunk) => {
      try {
        decoder.push(toBuffer(chunk), (frame) => this.handleFrame(peer, frame, socket.remoteAddress ?? '', mode))
      } catch (err) {
        peer.log.error('frame.decodeFailed', err)
        peer.fail(String(err), err)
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
        sessionId?: string
      }
      peer.name = hello.deviceName
      peer.sessionId = typeof hello.sessionId === 'string' ? hello.sessionId : null
      const trusted = this.trustedPeers.find(hello.identityId)
      peer.log.info('hello.recv', {
        mode: mode ?? 'initiator-ack',
        identityId: hello.identityId,
        deviceName: hello.deviceName,
        controlPort: hello.controlPort,
        trusted: Boolean(trusted),
        hasToken: Boolean(hello.reconnectToken),
        sessionId: peer.sessionId,
        knownSession: peer.sessionId ? Boolean(this.receiveSessions.get(peer.sessionId)) : false,
      })

      if (mode === 'auto') {
        if (trusted && hello.reconnectToken && trusted.reconnectToken === hello.reconnectToken) {
          void this.trustedPeers.upsert({ ...trusted, lastKnownHost: host })
          void (async () => {
            const dataPorts = await peer.channels.acceptAll()
            // receiveRoot must be ready before the ack: the sender starts streaming the
            // moment it sees 'paired', and any await between the ack write and
            // transfer.receive() attaching its frame handlers would drop those frames
            const ctx = await this.prepareReceive(peer)
            peer.control.write(
              encodeJsonFrame(MessageType.acknowledge, { kind: 'paired', reconnectToken: trusted.reconnectToken, resume: ctx.resume, dataPorts } satisfies PairingMessage),
            )
            void this.beginReceiving(peer, ctx)
          })().catch((err) => peer.fail(String(err), err))
        } else {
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
        this.armConfirmTimeout(peer)
        peer.control.write(encodeJsonFrame(MessageType.acknowledge, { kind: 'code', code: peer.pairingCode } satisfies PairingMessage))
        peer.pendingIdentityId = hello.identityId
        peer.pendingControlPort = hello.controlPort
      }
      return
    }

    if (frame.type === MessageType.cancel) {
      // remote cancelled while we're sending — stop the send loop promptly
      peer.transfer.cancel()
      return
    }

    if (frame.type !== MessageType.acknowledge) return
    const msg = JSON.parse(frame.payload.toString('utf8')) as PairingMessage

    if (msg.kind === 'code') {
      peer.log.info('manual.codeReceived', { code: msg.code })
      peer.pairingCode = msg.code
      peer.setState('awaitingConfirmation')
      this.armConfirmTimeout(peer)
      return
    }
    if (msg.kind === 'confirm') {
      peer.log.info('confirm.remote', { accepted: msg.accepted, localConfirmed: peer.localConfirmed })
      peer.remoteConfirmed = msg.accepted
      if (!msg.accepted) {
        peer.fail('Karşı taraf reddetti')
        return
      }
      this.tryFinalizePairing(peer).catch((err) => peer.fail(String(err), err))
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
      void this.trustedPeers.upsert({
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
    if (peer.role === 'initiator') return
    if (peer.finalized) return
    peer.finalized = true
    peer.clearConfirmTimer()

    const identityId = peer.pendingIdentityId ?? ''
    const reconnectToken = uuidv4()
    await this.trustedPeers.upsert({
      id: identityId,
      name: peer.name,
      lastKnownHost: peer.control.remoteAddress ?? '',
      lastKnownControlPort: peer.pendingControlPort ?? TRANSFER_CONSTANTS.controlPort,
      reconnectToken,
      pairedAtMs: Date.now(),
    })
    const dataPorts = await peer.channels.acceptAll()
    // receiveRoot must be ready before the ack (see the auto-reconnect path)
    const ctx = await this.prepareReceive(peer)
    peer.control.write(encodeJsonFrame(MessageType.acknowledge, { kind: 'paired', reconnectToken, resume: ctx.resume, dataPorts } satisfies PairingMessage))
    void this.beginReceiving(peer, ctx)
  }

  /**
   * Alma bağlamını hazırlar. Sürdürülen bir oturumda hedef kök ilk turdakiyle
   * aynı olmalı; aksi halde yarım dosyalar başka dizinde kalır.
   */
  private async prepareReceive(peer: PeerConnection): Promise<{ receiveRoot: string; resume?: ResumeState; journal: ReceiveJournal }> {
    const existing = peer.sessionId ? this.receiveSessions.get(peer.sessionId) : undefined
    const receiveRoot = existing?.receiveRoot ?? (await receiveRootFor(peer.name))
    if (!peer.sessionId) return { receiveRoot, journal: NO_JOURNAL }

    const record: ReceiveSessionRecord = existing ?? {
      sessionId: peer.sessionId,
      peerIdentityId: peer.pendingIdentityId ?? '',
      peerName: peer.name,
      receiveRoot,
      updatedAtMs: Date.now(),
      files: {},
    }
    const resume: ResumeState = { sessionId: record.sessionId, files: [] }
    for (const [relativePath, file] of Object.entries(record.files)) {
      if (file.done) {
        resume.files.push({ relativePath, committed: file.size, done: true })
        continue
      }
      // Günlüğü diskteki gerçek parça boyutuyla sınırla.
      const partPath = `${file.destPath}${TRANSFER_CONSTANTS.partSuffix}`
      let partSize = 0
      try {
        if (await RNFetchBlob.fs.exists(partPath)) partSize = Number((await RNFetchBlob.fs.stat(partPath)).size)
      } catch {
        partSize = 0
      }
      file.committed = Math.min(file.committed, partSize)
      resume.files.push({ relativePath, committed: file.committed, done: false })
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
    return { receiveRoot, resume, journal: this.makeJournal(record) }
  }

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
        store.put(record)
      },
      complete(relativePath) {
        const file = record.files[relativePath]
        if (!file) return
        file.done = true
        file.committed = file.size
        store.put(record)
      },
      flush() {
        void store.flush()
      },
      finish() {
        store.remove(record.sessionId)
      },
      cancel() {
        void store.discard(record.sessionId)
      },
    }
  }

  private async beginReceiving(peer: PeerConnection, ctx: { receiveRoot: string; journal: ReceiveJournal }): Promise<void> {
    peer.setState('receiving')
    peer.log.info('receive.start', { receiveRoot: ctx.receiveRoot })
    this.clearStaleProgress(peer)
    try {
      const summary = await peer.transfer.receive(peer.control, peer.channels, ctx.receiveRoot, ConflictPolicy.replace, ctx.journal)
      peer.transferSettled = true
      this.emit('complete', peer.id, summary)
      peer.errors = summary.errors
      peer.durationMs = summary.durationMs
      peer.log.info('receive.finished', { ...summary, ok: summary.errors.length === 0 })
      peer.setState('closed')
    } catch (err) {
      peer.fail(String(err))
    } finally {
      peer.channels.closeAll()
    }
  }

  private async runSend(peer: PeerConnection, host: string): Promise<void> {
    if (!peer.plan) return
    peer.log.info('send.start', { host, dataPorts: peer.dataPorts })
    this.clearStaleProgress(peer)
    try {
      await peer.channels.connectAll(host, peer.dataPorts ?? fallbackDataPorts(peer.pendingControlPort ?? TRANSFER_CONSTANTS.controlPort))
      const summary = await peer.transfer.send(peer.control, peer.channels, peer.plan, peer.resume)
      if (peer.state === 'reconnecting') {
        peer.log.info('send.partialIgnored', { sessionId: peer.sessionId, bytes: summary.bytesTransferred, attempt: peer.resumeAttempt })
        return
      }
      peer.transferSettled = true
      if (peer.sessionId && summary.errors.length === 0) {
        const record = this.sendSessions.get(peer.sessionId)
        if (record) {
          record.done = true
          this.sendSessions.remove(peer.sessionId)
        }
      }
      this.emit('complete', peer.id, summary)
      peer.errors = summary.errors
      peer.durationMs = summary.durationMs
      peer.log.info('send.finished', { ...summary, ok: summary.errors.length === 0 })
      peer.setState('closed')
    } catch (err) {
      peer.fail(String(err))
    } finally {
      peer.channels.closeAll()
    }
  }

  private armConfirmTimeout(peer: PeerConnection): void {
    peer.confirmTimer = setTimeout(() => {
      peer.confirmTimer = null
      if (!peer.finalized && peer.state === 'awaitingConfirmation') {
        peer.log.error('confirm.timeout', new Error('pairing confirmation timed out'), {
          waitedMs: TRANSFER_CONSTANTS.pairingConfirmTimeoutMs,
          localConfirmed: peer.localConfirmed,
          remoteConfirmed: peer.remoteConfirmed,
        })
        peer.fail('Eşleşme zaman aşımına uğradı')
      }
    }, TRANSFER_CONSTANTS.pairingConfirmTimeoutMs)
  }

  /** A finished session's numbers must not linger once the same peer starts a new transfer. */
  private clearStaleProgress(peer: PeerConnection): void {
    for (const [id, s] of this.sessions) {
      if (s !== peer && s.name === peer.name && (s.state === 'closed' || s.state === 'failed')) this.latestProgress.delete(id)
    }
  }

  private wireSessionEvents(peer: PeerConnection): void {
    peer.onFailure = () => this.tryScheduleResume(peer)
    peer.on('changed', () => this.emit('sessionsChanged', this.listSessions()))
    peer.on('progress', (progress: TransferProgress) => {
      this.latestProgress.set(peer.id, progress)
      this.emit('sessionsChanged', this.listSessions())
    })
    // 'error' yalnızca fail() yeniden bağlanmaya çeviremediğinde yayılır.
    peer.on('error', (message: string) => this.emit('error', peer.id, message))
  }
}

function toBuffer(chunk: unknown): Buffer {
  return typeof chunk === 'string' ? Buffer.from(chunk, 'base64') : Buffer.from(chunk as Uint8Array)
}

function lastPathSegment(p: string): string {
  const normalized = p.replace(/\\/g, '/').replace(/\/+$/, '')
  const idx = normalized.lastIndexOf('/')
  return idx >= 0 ? normalized.slice(idx + 1) : normalized
}
