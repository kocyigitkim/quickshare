// Gerçek bir masaüstü QuickShare düğümü — Electron penceresi olmadan,
// üretimdeki main.ts ile aynı servisleri (DiscoveryService + PairingManager)
// ayrı bir OS sürecinde çalıştırır. Testler bunu gerçek TCP/UDP üzerinden
// konuşan bir eş olarak kullanır.

import { createInterface } from 'node:readline'
import { mkdirSync } from 'node:fs'
import { TRANSFER_CONSTANTS, ConflictPolicy, type ReceiveSettings } from '../../shared/types.js'
import { logRoot, ConsoleSink, type LogRecord, type LogSink } from '../../shared/logger.js'
import { DiscoveryService } from '../../electron/discovery.js'
import { PairingManager } from '../../electron/pairing.js'
import type { Command, Event } from './runnerProtocol.js'

const portBase = Number(process.env.QUICKSHARE_PORT_BASE ?? TRANSFER_CONSTANTS.controlPort)
TRANSFER_CONSTANTS.controlPort = portBase
TRANSFER_CONSTANTS.autoReconnectPort = portBase + 1
if (process.env.QS_DISCOVERY_PORT) TRANSFER_CONSTANTS.discoveryPort = Number(process.env.QS_DISCOVERY_PORT)
if (process.env.QS_CONFIRM_TIMEOUT_MS) TRANSFER_CONSTANTS.pairingConfirmTimeoutMs = Number(process.env.QS_CONFIRM_TIMEOUT_MS)

const userData = process.env.QUICKSHARE_USER_DATA!
const receiveBase = process.env.QS_RECEIVE_DIR!
mkdirSync(userData, { recursive: true })
mkdirSync(receiveBase, { recursive: true })

function emit(event: Event): void {
  process.stdout.write(`${JSON.stringify(event)}\n`)
}

/** Tüm yapılandırılmış log kayıtlarını teste iletir — başarısızlıkta tam iz. */
class ForwardSink implements LogSink {
  write(record: LogRecord): void {
    emit({ ev: 'log', record })
  }
}
logRoot.setLevel((process.env.QUICKSHARE_LOG_LEVEL as 'debug') ?? 'debug')
logRoot.addSink(new ForwardSink())
if (process.env.QS_RUNNER_CONSOLE === '1') logRoot.addSink(new ConsoleSink(true))
process.on('uncaughtException', (err) => emit({ ev: 'fatal', error: { message: String(err), stack: err.stack } }))
process.on('unhandledRejection', (r) => emit({ ev: 'fatal', error: { message: String(r) } }))

const discovery = new DiscoveryService()
const pairing = new PairingManager(userData, discovery)
pairing.settings.patch({
  autoAccept: process.env.QS_AUTO_ACCEPT !== '0',
  defaultReceiveDir: receiveBase,
  language: 'en',
} satisfies Partial<ReceiveSettings> as ReceiveSettings)
discovery.start(pairing.identity.id, pairing.identity.deviceName)

pairing.on('sessionsChanged', (sessions) => emit({ ev: 'sessions', sessions }))
pairing.on('complete', (peerId, summary) => emit({ ev: 'complete', peerId, summary }))
pairing.on('error', (peerId, message) => emit({ ev: 'peerError', peerId, message }))

emit({
  ev: 'ready',
  identityId: pairing.identity.id,
  deviceName: pairing.identity.deviceName,
  controlPort: TRANSFER_CONSTANTS.controlPort,
  receiveBase,
  stack: 'desktop',
  platform: process.platform,
})

/** Bir oturumun canlı soketlerine erişim (hata enjeksiyonu için). */
interface PeerInternals {
  channels: { closeAll(): void }
  control: { destroy(): void }
}

function sessionInternals(peerId?: string): PeerInternals[] {
  const map = (pairing as unknown as { sessions: Map<string, PeerInternals> }).sessions
  const all = [...map.entries()]
  return (peerId ? all.filter(([id]) => id === peerId) : all).map(([, peer]) => peer)
}

async function handle(cmd: Command): Promise<unknown> {
  switch (cmd.cmd) {
    case 'info':
      return { identityId: pairing.identity.id, deviceName: pairing.identity.deviceName, controlPort: TRANSFER_CONSTANTS.controlPort, receiveBase }
    case 'listDevices':
      return discovery.list()
    case 'waitForDevice': {
      const deadline = Date.now() + Number(cmd.timeoutMs ?? 15000)
      while (Date.now() < deadline) {
        const hit = discovery.list().find((d) => d.identityId === cmd.identityId || d.name === cmd.deviceName)
        if (hit) return hit
        await sleep(150)
      }
      throw new Error(`Cihaz keşfedilemedi: ${String(cmd.identityId ?? cmd.deviceName)} — görülenler: ${JSON.stringify(discovery.list())}`)
    }
    case 'seedDevice':
      // Keşif yayınının ulaşmadığı ortamlarda (yerel döngü, izole CI ağı)
      // adresi doğrudan tohumlar — QR ile eşleşmenin yaptığının aynısı.
      discovery.addKnownDevice({
        identityId: String(cmd.identityId),
        name: String(cmd.deviceName),
        host: String(cmd.host),
        controlPort: Number(cmd.controlPort),
        lastSeenMs: Date.now(),
      })
      return null
    case 'startTransfer':
      return pairing.startTransfer({
        targetIdentityId: String(cmd.targetIdentityId),
        paths: cmd.paths as string[],
        conflictPolicy: (cmd.conflictPolicy as ConflictPolicy) ?? ConflictPolicy.replace,
      })
    case 'confirmPairing':
      pairing.confirmPairing(String(cmd.peerId), cmd.destDir as string | undefined)
      return null
    case 'rejectPairing':
      pairing.rejectPairing(String(cmd.peerId))
      return null
    case 'respondToIncoming':
      pairing.respondToIncoming(String(cmd.peerId), { accept: Boolean(cmd.accept), destDir: cmd.destDir as string | undefined })
      return null
    case 'cancelTransfer':
      pairing.cancelTransfer(String(cmd.peerId))
      return null
    case 'setSettings':
      return pairing.settings.patch(cmd.patch as Partial<ReceiveSettings>)
    case 'forgetPeers':
      for (const p of pairing.listTrustedPeers()) pairing.forgetTrustedPeer(p.id)
      return null
    case 'killDataChannels': {
      // hard=true (varsayılan): soketleri RST ile düşür — gerçek bir Wi-Fi
      // kopması / uygulama ölümü böyle görünür. Graceful end() karşı tarafın
      // yazmaya devam edebildiği yarı-kapalı bir soket bırakır ve kopmayı
      // hiç simüle etmez.
      const hard = cmd.hard !== false
      const peers = sessionInternals(cmd.peerId as string | undefined)
      let sockets = 0
      for (const peerEntry of peers) {
        const pool = peerEntry.channels as unknown as { sockets?: { destroy?: () => void }[] }
        if (hard && Array.isArray(pool.sockets)) {
          for (const socket of pool.sockets) {
            socket.destroy?.()
            sockets += 1
          }
        }
        peerEntry.channels.closeAll()
      }
      return { killed: peers.length, sockets }
    }
    case 'killControl': {
      const peers = sessionInternals(cmd.peerId as string | undefined)
      peers.forEach((p) => p.control.destroy())
      return { killed: peers.length }
    }
    case 'setLogLevel':
      logRoot.setLevel(cmd.level as 'debug')
      return null
    case 'shutdown':
      discovery.stop()
      pairing.shutdown()
      setTimeout(() => process.exit(0), 50)
      return null
    default:
      throw new Error(`Bilinmeyen komut: ${String(cmd.cmd)}`)
  }
}

// Bellek örnekleyici: GB'lık aktarımlarda tamponlamanın sınırlı kaldığını
// kanıtlar. Yalnızca test koşucusunda çalışır, ürün koduna dokunmaz.
const memLog = logRoot.logger('runner')
setInterval(() => {
  const m = process.memoryUsage()
  // info seviyesinde: büyük dosya testleri gürültüyü kısmak için 'info'
  // ile koşuyor ve bellek tavanı iddiası ölçüme dayanmak zorunda.
  memLog.info('mem', {
    rssMB: Math.round(m.rss / 1024 / 1024),
    heapMB: Math.round(m.heapUsed / 1024 / 1024),
    externalMB: Math.round(m.external / 1024 / 1024),
    arrayBuffersMB: Math.round(m.arrayBuffers / 1024 / 1024),
  })
}, 1000).unref()

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return
  const cmd = JSON.parse(line) as Command
  handle(cmd).then(
    (value) => emit({ ev: 'result', id: cmd.id, ok: true, value: value ?? null }),
    (err: Error & { code?: string }) => emit({ ev: 'result', id: cmd.id, ok: false, error: { message: err.message, stack: err.stack, code: err.code } }),
  )
})
