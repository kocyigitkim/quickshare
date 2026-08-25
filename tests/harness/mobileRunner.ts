// Gerçek mobil QuickShare düğümü — mobile/src/services altındaki ÜRETİM
// kodunun (protocol / dataChannels / transfer / pairing / discovery) aynısını,
// React Native native modülleri Node karşılıklarıyla değiştirilmiş halde
// ayrı bir OS sürecinde çalıştırır.
//
// Kapsamı dürüstçe: bu, RN'in JS katmanının gerçek TCP/UDP üzerinde
// masaüstüyle tel uyumluluğunu (framing, chunk sırası, checksum, akış
// kontrolü) doğrular. Cihaz çalışma zamanına özgü davranışlar (Hermes
// bellek limitleri, arka plana atılma, gerçek radyo) tests/device
// altındaki gerçek cihaz koşusuyla kapsanır.

import { createInterface } from 'node:readline'
import { mkdirSync } from 'node:fs'
import { TRANSFER_CONSTANTS, ConflictPolicy } from '../../mobile/src/shared/types'
import { logRoot, ConsoleSink, type LogRecord, type LogSink } from '../../mobile/src/shared/logger'
import { DiscoveryService } from '../../mobile/src/services/discovery'
import { PairingManager } from '../../mobile/src/services/pairing'
import type { Command, Event } from './runnerProtocol.js'

const portBase = Number(process.env.QUICKSHARE_PORT_BASE ?? TRANSFER_CONSTANTS.controlPort)
TRANSFER_CONSTANTS.controlPort = portBase
TRANSFER_CONSTANTS.autoReconnectPort = portBase + 1
if (process.env.QS_DISCOVERY_PORT) TRANSFER_CONSTANTS.discoveryPort = Number(process.env.QS_DISCOVERY_PORT)
if (process.env.QS_CONFIRM_TIMEOUT_MS) TRANSFER_CONSTANTS.pairingConfirmTimeoutMs = Number(process.env.QS_CONFIRM_TIMEOUT_MS)

const docDir = process.env.QS_DOC_DIR!
mkdirSync(docDir, { recursive: true })
mkdirSync(process.env.QS_CACHE_DIR!, { recursive: true })

function emit(event: Event): void {
  process.stdout.write(`${JSON.stringify(event)}\n`)
}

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
const pairing = new PairingManager(discovery)

pairing.on('sessionsChanged', (sessions: unknown[]) => emit({ ev: 'sessions', sessions }))
pairing.on('complete', (peerId: string, summary: unknown) => emit({ ev: 'complete', peerId, summary }))
pairing.on('error', (peerId: string, message: string) => emit({ ev: 'peerError', peerId, message }))

interface PeerInternals {
  channels: { closeAll(): void }
  control: { destroy(): void }
}

function sessionInternals(peerId?: string): PeerInternals[] {
  const map = (pairing as unknown as { sessions: Map<string, PeerInternals> }).sessions
  const all = [...map.entries()]
  return (peerId ? all.filter(([id]) => id === peerId) : all).map(([, peer]) => peer)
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

async function handle(cmd: Command): Promise<unknown> {
  switch (cmd.cmd) {
    case 'info':
      return { identityId: pairing.identity.id, deviceName: pairing.identity.deviceName, controlPort: TRANSFER_CONSTANTS.controlPort, receiveBase: `${docDir}/QuickShare` }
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
      pairing.confirmPairing(String(cmd.peerId))
      return null
    case 'rejectPairing':
      pairing.rejectPairing(String(cmd.peerId))
      return null
    case 'respondToIncoming':
      return null // mobil taraf güvenilen eşten geleni her zaman kabul eder
    case 'cancelTransfer':
      pairing.cancelTransfer(String(cmd.peerId))
      return null
    case 'setSettings':
      return null
    case 'forgetPeers':
      for (const p of pairing.listTrustedPeers()) await pairing.forgetTrustedPeer(p.id)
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

void pairing.init().then(() => {
  discovery.start(pairing.identity.id, pairing.identity.deviceName)
  emit({
    ev: 'ready',
    identityId: pairing.identity.id,
    deviceName: pairing.identity.deviceName,
    controlPort: TRANSFER_CONSTANTS.controlPort,
    receiveBase: `${docDir}/QuickShare`,
    stack: 'mobile',
    platform: process.env.QS_FAKE_PLATFORM ?? 'ios',
  })
})

createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return
  const cmd = JSON.parse(line) as Command
  handle(cmd).then(
    (value) => emit({ ev: 'result', id: cmd.id, ok: true, value: value ?? null }),
    (err: Error & { code?: string }) => emit({ ev: 'result', id: cmd.id, ok: false, error: { message: err.message, stack: err.stack, code: err.code } }),
  )
})
