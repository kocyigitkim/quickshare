// İki eş arasında uçtan uca tam akışı (keşif → eşleşme → aktarım → doğrulama)
// yürüten yardımcı. Testler yalnızca "kim kime, neyi" der.

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Peer, type Stack, type Summary } from './peer.js'
import { ConflictPolicy } from '../../shared/types.js'

// macOS'ta geçici (ephemeral) port aralığı 49152'den başlar; sabit veri
// kanalı portlarını oraya koymak rastgele EADDRINUSE üretir. Üretimdeki
// 47100-47113 aralığının hemen altında, çakışmayan bir bant seçilir.
const PORT_FLOOR = 45_000
const PORT_CEIL = 46_800
let portCursor = PORT_FLOOR

/** Her test kendi port aralığını ve keşif portunu alır — paralel koşumda çakışma olmaz. */
export function allocPorts(): { a: number; b: number; discovery: number } {
  if (portCursor > PORT_CEIL) portCursor = PORT_FLOOR
  const base = portCursor
  portCursor += 100
  return { a: base, b: base + 40, discovery: base + 90 }
}

export interface LabState {
  dir: string
  peers: Peer[]
  dispose: () => Promise<void>
}

export interface PeerSpec {
  name: string
  stack: Stack
  platform?: 'ios' | 'android'
  autoAccept?: boolean
  logLevel?: 'trace' | 'debug' | 'info'
  echo?: boolean
}

export interface Lab extends LabState {
  a: Peer
  b: Peer
  /** Başarısızlıkta her iki eşin teşhis dökümü. */
  diagnostics(): string
}

/** İkiden fazla eş gerektiren senaryolar için (aynı keşif portunu paylaşırlar). */
export async function startPeers(specs: PeerSpec[], options: { keepDir?: boolean } = {}): Promise<{ dir: string; peers: Peer[]; diagnostics(): string; dispose(): Promise<void> }> {
  const dir = mkdtempSync(join(tmpdir(), 'quickshare-e2e-'))
  const ports = allocPorts()
  const peers: Peer[] = []
  for (const [index, spec] of specs.entries()) {
    peers.push(
      await Peer.start({
        name: spec.name,
        stack: spec.stack,
        platform: spec.platform,
        // Kontrol portları ayrı; veri portlarını artık işletim sistemi atıyor.
        portBase: ports.a + index * 10,
        discoveryPort: ports.discovery,
        workDir: join(dir, spec.name),
        autoAccept: spec.autoAccept,
        logLevel: spec.logLevel ?? 'debug',
        echo: spec.echo,
      }),
    )
  }
  return {
    dir,
    peers,
    diagnostics: () => peers.map((p) => p.formatDiagnostics()).join('\n\n'),
    dispose: async () => {
      await Promise.all(peers.map((p) => p.stop()))
      if (process.env.QS_DUMP_LOGS === '1') for (const p of peers) console.log(`[log] ${p.writeLogFile('tests/.artifacts')}`)
      if (!options.keepDir) rmSync(dir, { recursive: true, force: true })
    },
  }
}

export async function startLab(specA: PeerSpec, specB: PeerSpec, options: { keepDir?: boolean } = {}): Promise<Lab> {
  const dir = mkdtempSync(join(tmpdir(), 'quickshare-e2e-'))
  const ports = allocPorts()
  const a = await Peer.start({
    name: specA.name,
    stack: specA.stack,
    platform: specA.platform,
    portBase: ports.a,
    discoveryPort: ports.discovery,
    workDir: join(dir, specA.name),
    autoAccept: specA.autoAccept,
    logLevel: specA.logLevel ?? 'debug',
    echo: specA.echo,
  })
  const b = await Peer.start({
    name: specB.name,
    stack: specB.stack,
    platform: specB.platform,
    portBase: ports.b,
    discoveryPort: ports.discovery,
    workDir: join(dir, specB.name),
    autoAccept: specB.autoAccept,
    logLevel: specB.logLevel ?? 'debug',
    echo: specB.echo,
  })
  const peers = [a, b]
  return {
    dir,
    peers,
    a,
    b,
    diagnostics: () => peers.map((p) => p.formatDiagnostics()).join('\n\n'),
    dispose: async () => {
      await Promise.all(peers.map((p) => p.stop()))
      // QS_DUMP_LOGS=1: her eşin tam JSONL akışını tests/.artifacts altına yaz.
      // Kesilmiş teşhis kuyruğu yetmediğinde tüm oturumu incelemek için.
      if (process.env.QS_DUMP_LOGS === '1') {
        for (const p of peers) console.log(`[log] ${p.writeLogFile('tests/.artifacts')}`)
      }
      if (!options.keepDir) rmSync(dir, { recursive: true, force: true })
    },
  }
}

/**
 * Keşif tamamlanana kadar bekler. Yerel makinede UDP yayını her zaman
 * geri dönmediğinden, keşif başarısız olursa doğrudan 127.0.0.1 üzerinden
 * tohumlar — testin konusu keşif değilse akış devam etmeli.
 * Keşif özellikle test ediliyorsa `requireBroadcast: true` verilir.
 */
export async function ensureDiscovered(from: Peer, to: Peer, options: { requireBroadcast?: boolean; timeoutMs?: number } = {}): Promise<'broadcast' | 'seeded'> {
  try {
    await from.discover(to, options.timeoutMs ?? (options.requireBroadcast ? 20000 : 6000))
    return 'broadcast'
  } catch (err) {
    if (options.requireBroadcast) throw err
    await from.send({ cmd: 'seedDevice', identityId: to.identityId, deviceName: to.deviceName, host: '127.0.0.1', controlPort: to.options.portBase })
    return 'seeded'
  }
}

export interface TransferOutcome {
  senderSummary: Summary
  receiverSummary: Summary
  pairingMode: 'manual' | 'auto'
  wallMs: number
}

/**
 * Tam bir aktarım turu: gönderici bağlanır, (ilk kez ise) her iki tarafta
 * kod onaylanır, aktarım biter ve iki taraftaki özet döner.
 */
export async function runTransfer(
  sender: Peer,
  receiver: Peer,
  paths: string[],
  options: { conflictPolicy?: ConflictPolicy; timeoutMs?: number; destDir?: string; expectManual?: boolean } = {},
): Promise<TransferOutcome> {
  const timeoutMs = options.timeoutMs ?? 120_000
  const startedAt = Date.now()
  const senderCompletionsBefore = sender.completions.length
  const receiverCompletionsBefore = receiver.completions.length

  const { peerId } = await sender.send<{ peerId: string }>({
    cmd: 'startTransfer',
    targetIdentityId: receiver.identityId,
    paths,
    conflictPolicy: options.conflictPolicy ?? ConflictPolicy.replace,
  })

  // Manuel eşleşme mi, güvenilen eşle otomatik mi olduğunu durumdan anla.
  let pairingMode: 'manual' | 'auto' = 'auto'
  await sender.waitFor(
    () => {
      const s = sender.sessions.find((x) => x.peerId === peerId)
      return Boolean(s && (s.state === 'awaitingConfirmation' || s.state === 'sending' || s.state === 'closed' || s.state === 'failed'))
    },
    20_000,
    'gönderici eşleşme durumu',
  )
  const senderSession = sender.sessions.find((x) => x.peerId === peerId)
  if (senderSession?.state === 'awaitingConfirmation') {
    pairingMode = 'manual'
    await receiver.waitFor(() => receiver.sessions.some((s) => s.state === 'awaitingConfirmation'), 20_000, 'alıcı eşleşme durumu')
    const receiverSession = receiver.sessions.find((s) => s.state === 'awaitingConfirmation')!
    if (senderSession.pairingCode !== receiverSession.pairingCode) {
      throw new Error(`Eşleşme kodları farklı: gönderici=${senderSession.pairingCode} alıcı=${receiverSession.pairingCode}`)
    }
    await receiver.send({ cmd: 'confirmPairing', peerId: receiverSession.peerId, destDir: options.destDir })
    await sender.send({ cmd: 'confirmPairing', peerId })
  }
  if (options.expectManual !== undefined && (pairingMode === 'manual') !== options.expectManual) {
    throw new Error(`Beklenen eşleşme modu ${options.expectManual ? 'manual' : 'auto'}, gerçekleşen ${pairingMode}`)
  }

  // Bir taraf çökerse zaman aşımını beklemek yerine gerçek hatayı yükselt:
  // testin çıktısı "60sn doldu" değil, "EADDRINUSE @listen 47113" olmalı.
  const failFast = (peer: Peer, before: number) => async (): Promise<Summary> => {
    await peer.waitFor(
      () => peer.completions.length > before || peer.fatals.length > 0 || peer.sessions.some((s) => s.state === 'failed'),
      timeoutMs,
      'aktarım tamamlanması',
    )
    if (peer.completions.length > before) return peer.completions[peer.completions.length - 1].summary
    const failed = peer.sessions.filter((s) => s.state === 'failed')
    throw new Error(
      `${peer.options.name}: oturum başarısız oldu.\n` +
        `oturum hataları: ${JSON.stringify(failed.map((s) => s.errors))}\n` +
        `ölümcül: ${JSON.stringify(peer.fatals)}\n` +
        peer.formatDiagnostics(30),
    )
  }

  const [senderSummary, receiverSummary] = await Promise.all([failFast(sender, senderCompletionsBefore)(), failFast(receiver, receiverCompletionsBefore)()])

  return { senderSummary, receiverSummary, pairingMode, wallMs: Date.now() - startedAt }
}

/** Alıcının bu göndericiden gelenleri yazdığı kök. */
export function receiveRootFor(receiver: Peer, sender: Peer): string {
  const safe = sender.deviceName.replace(/[\\/\0]/g, '_')
  return receiver.options.stack === 'desktop' ? join(receiver.receiveDir, safe) : join(receiver.receiveDir, 'QuickShare', safe)
}
