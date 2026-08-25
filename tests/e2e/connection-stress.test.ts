// Bağlantı dayanıklılığı: aktarım hacmi değil, BAĞLANTI KURULUMU ve
// OTURUM YAŞAM DÖNGÜSÜ test edilir.
//
// Her tur: bağlan → eşleş → 10 küçük dosya → temiz kapan. Yüzlerce kez.
// Aranan regresyonlar:
//   - port/dinleyici sızıntısı (EADDRINUSE)
//   - soket veya dosya tanıtıcısı sızıntısı
//   - askıda kalan oturum (state 'closed'/'failed'e hiç ulaşmaması)
//   - oturum durumlarının sırasız ilerlemesi
//   - tur sayısı arttıkça yavaşlama (bellek/GC baskısı)

import { describe, it, expect, afterEach } from 'vitest'
import { mkdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { startLab, runTransfer, ensureDiscovered, receiveRootFor, type Lab, type PeerSpec } from '../harness/scenario.js'
import { buildTree, snapshotTree } from '../harness/fixtures.js'
import type { Peer } from '../harness/peer.js'

/** Tur sayısı: varsayılan 100, QS_STRESS_ROUNDS ile artırılabilir. */
const ROUNDS = Number(process.env.QS_STRESS_ROUNDS ?? 100)
const FILES_PER_ROUND = 10

let lab: Lab | null = null
afterEach(async () => {
  await lab?.dispose()
  lab = null
})

const DESKTOP = (name: string): PeerSpec => ({ name, stack: 'desktop', logLevel: 'info' })
const IOS: PeerSpec = { name: 'iPhone', stack: 'mobile', platform: 'ios', logLevel: 'info' }
const ANDROID: PeerSpec = { name: 'Pixel', stack: 'mobile', platform: 'android', logLevel: 'info' }

interface RoundResult {
  round: number
  ms: number
  pairingMode: 'manual' | 'auto'
  files: number
}

/** Bir turda gönderilecek 10 küçük dosyayı üretir (tur başına farklı içerik). */
function makeRoundFiles(dir: string, round: number): string[] {
  const root = join(dir, `tur-${round}`)
  const textFiles: Record<string, string> = {}
  for (let i = 0; i < FILES_PER_ROUND; i++) {
    textFiles[`dosya-${i}.txt`] = `tur=${round} dosya=${i} ${'x'.repeat(200 + ((round * 7 + i) % 500))}`
  }
  buildTree(root, { textFiles })
  return Object.keys(textFiles).map((n) => join(root, n))
}

/**
 * Bir eşin oturum yaşam döngüsünün nizami olduğunu doğrular:
 * durumlar sırayla ilerlemeli ve her oturum uçta bir SON duruma varmalı.
 */
function assertSessionLifecycle(peer: Peer, expectedSessions: number): void {
  const transitions = peer.logsFor('state').map((r) => ({ sid: r.sid, from: String(r.data?.from), to: String(r.data?.to) }))
  const bySid = new Map<string, { from: string; to: string }[]>()
  for (const t of transitions) {
    if (!t.sid) continue
    const list = bySid.get(t.sid) ?? []
    list.push(t)
    bySid.set(t.sid, list)
  }

  expect(bySid.size, `${peer.options.name}: beklenen oturum sayısı ${expectedSessions}, görülen ${bySid.size}`).toBe(expectedSessions)

  const TERMINAL = new Set(['closed', 'failed'])
  for (const [sid, list] of bySid) {
    // Zincir tutarlı olmalı: her geçişin 'from'u bir öncekinin 'to'su.
    for (let i = 1; i < list.length; i++) {
      expect(list[i].from, `${peer.options.name}/${sid}: durum zinciri kopuk -> ${JSON.stringify(list)}`).toBe(list[i - 1].to)
    }
    // İlk geçiş 'connecting'ten başlamalı, son durum terminal olmalı.
    expect(list[0].from, `${peer.options.name}/${sid}: oturum 'connecting' dışında başladı`).toBe('connecting')
    const last = list[list.length - 1].to
    expect(TERMINAL.has(last), `${peer.options.name}/${sid}: oturum terminal duruma ulaşmadı (son: ${last})`).toBe(true)
    expect(last, `${peer.options.name}/${sid}: oturum 'failed' bitti -> ${JSON.stringify(list)}`).toBe('closed')
  }
}

/** Kaynak sızıntısı göstergesi olan log olaylarının hiç oluşmadığını doğrular. */
function assertNoResourceLeak(lab: Lab): void {
  for (const peer of lab.peers) {
    const leaks = peer.logs.filter((r) => ['listen.failed', 'connect.failed', 'write.noChannels', 'write.channelClosed', 'socket.error'].includes(r.event))
    expect(
      leaks.length,
      `${peer.options.name}: kaynak/port sızıntısı belirtisi (${leaks.length} olay):\n${leaks
        .slice(0, 8)
        .map((r) => JSON.stringify({ event: r.event, data: r.data, err: r.err?.code ?? r.err?.message }))
        .join('\n')}`,
    ).toBe(0)
    expect(peer.fatals, `${peer.options.name}: ölümcül hata`).toEqual([])
  }
}

async function stressRun(label: string, aSpec: PeerSpec, bSpec: PeerSpec): Promise<void> {
  lab = await startLab(aSpec, bSpec)
  const { a: sender, b: receiver } = lab
  // Testin gerçekten istenen yığınları konuşturduğunun kanıtı: koşucular
  // kendi kimliklerini 'ready' olayında bildirir.
  expect(sender.reportedStack, `${label}: gönderici yığını beklenenden farklı`).toBe(aSpec.stack)
  expect(receiver.reportedStack, `${label}: alıcı yığını beklenenden farklı`).toBe(bSpec.stack)
  if (aSpec.platform) expect(sender.reportedPlatform).toBe(aSpec.platform)
  if (bSpec.platform) expect(receiver.reportedPlatform).toBe(bSpec.platform)
  await ensureDiscovered(sender, receiver, { requireBroadcast: true })

  const srcRoot = join(lab.dir, 'kaynak')
  mkdirSync(srcRoot, { recursive: true })
  const results: RoundResult[] = []

  for (let round = 0; round < ROUNDS; round++) {
    const paths = makeRoundFiles(srcRoot, round)
    const t0 = Date.now()
    const outcome = await runTransfer(sender, receiver, paths, { timeoutMs: 60_000 })

    // Her tur %100 başarılı olmalı — tek bir hata bile kabul edilmez.
    expect(
      [...outcome.senderSummary.errors, ...outcome.receiverSummary.errors],
      `${label} tur ${round}: aktarım hatası\n${lab.diagnostics()}`,
    ).toEqual([])
    expect(outcome.senderSummary.filesTransferred, `${label} tur ${round}: gönderilen dosya sayısı`).toBe(FILES_PER_ROUND)
    expect(outcome.receiverSummary.filesTransferred, `${label} tur ${round}: alınan dosya sayısı`).toBe(FILES_PER_ROUND)
    // İlk tur manuel kod ile, sonrakiler token ile otomatik olmalı.
    expect(outcome.pairingMode, `${label} tur ${round}: beklenmeyen eşleşme modu`).toBe(round === 0 ? 'manual' : 'auto')

    results.push({ round, ms: Date.now() - t0, pairingMode: outcome.pairingMode, files: outcome.receiverSummary.filesTransferred })
  }

  // Hedefte tüm turların bütün dosyaları, içerikleri bozulmadan durmalı.
  const destRoot = receiveRootFor(receiver, sender)
  expect(existsSync(destRoot), `${label}: hedef kök oluşmadı`).toBe(true)
  const delivered = await snapshotTree(destRoot)
  const deliveredFiles = [...delivered.entries()].filter(([, e]) => e.kind === 'file')
  expect(deliveredFiles.length, `${label}: hedefteki dosya sayısı`).toBe(FILES_PER_ROUND)
  // Son turun içeriği en güncel hali olmalı (replace politikası).
  const lastRoundSrc = await snapshotTree(join(srcRoot, `tur-${ROUNDS - 1}`))
  for (const [name, entry] of lastRoundSrc) {
    expect(delivered.get(name)?.sha256, `${label}: ${name} son turun içeriğiyle eşleşmiyor`).toBe(entry.sha256)
  }

  // Oturum yaşam döngüsü: her turda tam bir oturum, hepsi 'closed' ile bitmiş.
  assertSessionLifecycle(sender, ROUNDS)
  assertSessionLifecycle(receiver, ROUNDS)
  assertNoResourceLeak(lab)

  // Yavaşlama kontrolü: son onda birin ortalaması, ilk onda birin 6 katını
  // aşmamalı (sızıntı kaynaklı bozulmayı yakalar; mutlak süreyi değil).
  const slice = Math.max(1, Math.floor(ROUNDS / 10))
  const firstAvg = results.slice(0, slice).reduce((s, r) => s + r.ms, 0) / slice
  const lastAvg = results.slice(-slice).reduce((s, r) => s + r.ms, 0) / slice
  const totalMs = results.reduce((s, r) => s + r.ms, 0)
  console.log(
    `[stres] ${label}: ${ROUNDS} tur × ${FILES_PER_ROUND} dosya = ${ROUNDS * FILES_PER_ROUND} aktarım, ` +
      `toplam ${(totalMs / 1000).toFixed(1)} sn, tur ortalaması ${(totalMs / ROUNDS).toFixed(0)} ms ` +
      `(ilk %10: ${firstAvg.toFixed(0)} ms, son %10: ${lastAvg.toFixed(0)} ms), ` +
      `RSS gönderen=${sender.maxRssMB()}MB alan=${receiver.maxRssMB()}MB`,
  )
  expect(lastAvg, `${label}: turlar ilerledikçe belirgin yavaşlama (ilk %10 ${firstAvg.toFixed(0)}ms → son %10 ${lastAvg.toFixed(0)}ms)`).toBeLessThan(
    Math.max(firstAvg * 6, 1500),
  )
  // Uzun koşuda bellek büyümemeli. (Örnekleyici saniyede bir yazar; çok kısa
  // koşularda hiç örnek olmayabilir — o durumda iddia atlanır, 0 ile geçmez.)
  if (sender.maxRssMB() > 0) expect(sender.maxRssMB(), `${label}: gönderici belleği büyüdü`).toBeLessThan(500)
  if (receiver.maxRssMB() > 0) expect(receiver.maxRssMB(), `${label}: alıcı belleği büyüdü`).toBeLessThan(500)
}

describe(`bağlantı stres testi — ${ROUNDS} tur × ${FILES_PER_ROUND} dosya`, () => {
  it('masaüstü ↔ masaüstü', async () => {
    await stressRun('masaüstü→masaüstü', DESKTOP('Gonderen'), DESKTOP('Alan'))
  }, 900_000)

  it('masaüstü → iOS', async () => {
    await stressRun('masaüstü→iOS', DESKTOP('Masaustu'), IOS)
  }, 900_000)

  it('iOS → masaüstü', async () => {
    await stressRun('iOS→masaüstü', IOS, DESKTOP('Masaustu'))
  }, 900_000)

  it('masaüstü → Android', async () => {
    await stressRun('masaüstü→Android', DESKTOP('Masaustu'), ANDROID)
  }, 900_000)

  it('Android → masaüstü', async () => {
    await stressRun('Android→masaüstü', ANDROID, DESKTOP('Masaustu'))
  }, 900_000)

  it('iOS ↔ Android', async () => {
    await stressRun('iOS→Android', IOS, ANDROID)
  }, 900_000)
})
