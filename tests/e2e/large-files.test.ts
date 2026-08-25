// Büyük hacimli (GB seviyesi) aktarım kapsamı.
//
// Amaç: 1 GB'ın çok üstündeki dosyalarda
//   - bellek sabit kalıyor mu (geri basınç gerçekten çalışıyor mu),
//   - 64-bit offset/uzunluk aritmetiği doğru mu (2 GB ve 4 GB sınırları),
//   - checksum akış halinde doğrulanıyor mu,
//   - hız makul mu
// sorularının hepsi ölçülerek yanıtlanıyor.
//
// Varsayılan boyut 1 GB'dir; daha ağır koşu için:
//   QS_LARGE_GB=5  npx vitest run tests/e2e/large-files.test.ts
//   QS_HUGE=1      -> 2 GB ve 4 GB sınır testlerini de açar (çok yer/zaman ister)
//
// Eş süreçler --max-old-space-size=512 ile başlatılır: sınırsız tamponlama
// yapan bir regresyon testi geçemez, süreç OOM ile ölür.

import { describe, it, expect, afterEach } from 'vitest'
import { mkdirSync, statSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { startLab, runTransfer, ensureDiscovered, receiveRootFor, type Lab } from '../harness/scenario.js'
import { writeBigFile, hashFile, freeDiskBytes } from '../harness/fixtures.js'
import { expectClean } from '../harness/expect.js'

const GB = 1024 * 1024 * 1024
const LARGE_GB = Number(process.env.QS_LARGE_GB ?? 1)
const HUGE = process.env.QS_HUGE === '1'
/** Aktarımı kabul edilebilir bir üst sınırla ölçer: 1 GB için 5 dakika. */
const timeoutForBytes = (bytes: number): number => Math.max(180_000, Math.ceil(bytes / GB) * 300_000)

let lab: Lab | null = null
afterEach(async () => {
  await lab?.dispose()
  lab = null
})

/** Yer yoksa testi atla — CI'da yanlış kırmızı üretmemek için. */
function requireDisk(path: string, bytes: number, ctx: { skip: () => void }): boolean {
  const free = freeDiskBytes(path)
  // Kaynak + hedef kopya = 2x, üstüne pay.
  if (free < bytes * 2.4) {
    console.warn(`ATLANIYOR: ${Math.round(bytes / GB)} GB testi için yeterli disk yok (boş: ${Math.round(free / GB)} GB)`)
    ctx.skip()
    return false
  }
  return true
}

interface Measurement {
  bytes: number
  wallMs: number
  mbps: number
  senderMaxRssMB: number
  receiverMaxRssMB: number
}

async function measureSingleFile(l: Lab, sizeBytes: number, seed: number, label: string): Promise<Measurement> {
  const src = join(l.dir, 'kaynak')
  mkdirSync(src, { recursive: true })
  const file = join(src, `${label}.bin`)
  const written = writeBigFile(file, sizeBytes, seed)
  expect(statSync(file).size).toBe(sizeBytes)

  const outcome = await runTransfer(l.a, l.b, [file], { timeoutMs: timeoutForBytes(sizeBytes) })
  expectClean(outcome, l)
  expect(outcome.senderSummary.bytesTransferred).toBe(sizeBytes)
  expect(outcome.receiverSummary.bytesTransferred).toBe(sizeBytes)

  // Hedefteki dosya bit bazında aynı olmalı (akış halinde hash).
  const dest = join(receiveRootFor(l.b, l.a), `${label}.bin`)
  expect(statSync(dest).size, 'hedef dosya boyutu farklı').toBe(sizeBytes)
  expect(await hashFile(dest), 'hedef dosyanın SHA-256 özeti kaynakla uyuşmuyor').toBe(written.sha256)

  // Kaynağı hemen sil: 10 GB'lık koşularda diski tüketmemek için.
  rmSync(file, { force: true })
  rmSync(dest, { force: true })

  const m: Measurement = {
    bytes: sizeBytes,
    wallMs: outcome.wallMs,
    mbps: Math.round((sizeBytes / 1024 / 1024 / (outcome.wallMs / 1000)) * 10) / 10,
    senderMaxRssMB: l.a.maxRssMB(),
    receiverMaxRssMB: l.b.maxRssMB(),
  }
  console.log(
    `[büyük dosya] ${label}: ${(sizeBytes / GB).toFixed(2)} GB, ${(m.wallMs / 1000).toFixed(1)} sn, ${m.mbps} MB/s, ` +
      `RSS gönderen=${m.senderMaxRssMB}MB alan=${m.receiverMaxRssMB}MB`,
  )
  return m
}

describe('GB seviyesi tek dosya', () => {
  it(`masaüstü → masaüstü: ${LARGE_GB} GB dosyayı bozulmadan ve sabit bellekle taşır`, async (ctx) => {
    lab = await startLab({ name: 'Gonderen', stack: 'desktop', logLevel: 'info' }, { name: 'Alan', stack: 'desktop', logLevel: 'info' })
    if (!requireDisk(lab.dir, LARGE_GB * GB, ctx)) return
    await ensureDiscovered(lab.a, lab.b, { requireBroadcast: true })
    const m = await measureSingleFile(lab, LARGE_GB * GB, 101, 'buyuk')
    // Sınırsız tamponlama regresyonunun ana kalkanı: 512 MB heap sınırı
    // altında çalışan süreçlerin RSS'i dosya boyutuyla ölçeklenmemeli.
    expect(m.senderMaxRssMB, 'gönderici belleği dosya boyutuyla birlikte büyümüş').toBeLessThan(600)
    expect(m.receiverMaxRssMB, 'alıcı belleği dosya boyutuyla birlikte büyümüş').toBeLessThan(600)
  }, 1_800_000)

  it(`masaüstü → iOS: ${LARGE_GB} GB dosyayı bozulmadan taşır`, async (ctx) => {
    lab = await startLab({ name: 'Masaustu', stack: 'desktop', logLevel: 'info' }, { name: 'iPhone', stack: 'mobile', platform: 'ios', logLevel: 'info' })
    if (!requireDisk(lab.dir, LARGE_GB * GB, ctx)) return
    await ensureDiscovered(lab.a, lab.b, { requireBroadcast: true })
    const m = await measureSingleFile(lab, LARGE_GB * GB, 102, 'buyuk')
    // Mobil alıcı yeniden sıralama tamponu tutar; sınırlı kalmalı.
    expect(m.receiverMaxRssMB, 'mobil alıcının yeniden sıralama tamponu şişmiş').toBeLessThan(600)
  }, 1_800_000)

  it(`Android → masaüstü: ${LARGE_GB} GB dosyayı bozulmadan taşır`, async (ctx) => {
    lab = await startLab({ name: 'Pixel', stack: 'mobile', platform: 'android', logLevel: 'info' }, { name: 'Masaustu', stack: 'desktop', logLevel: 'info' })
    if (!requireDisk(lab.dir, LARGE_GB * GB, ctx)) return
    await ensureDiscovered(lab.a, lab.b, { requireBroadcast: true })
    const m = await measureSingleFile(lab, LARGE_GB * GB, 103, 'buyuk')
    expect(m.senderMaxRssMB, 'mobil gönderici belleği şişmiş').toBeLessThan(600)
  }, 1_800_000)
})

describe('birden fazla GB dosya aynı oturumda', () => {
  it('4 adet 512 MB dosyayı eşzamanlı akışla eksiksiz taşır', async (ctx) => {
    const each = 512 * 1024 * 1024
    const total = each * 4
    lab = await startLab({ name: 'Gonderen', stack: 'desktop', logLevel: 'info' }, { name: 'Alan', stack: 'desktop', logLevel: 'info' })
    if (!requireDisk(lab.dir, total, ctx)) return
    await ensureDiscovered(lab.a, lab.b, { requireBroadcast: true })

    const src = join(lab.dir, 'kaynak')
    mkdirSync(src, { recursive: true })
    const expected = new Map<string, string>()
    const paths: string[] = []
    for (let i = 0; i < 4; i++) {
      const p = join(src, `parca-${i}.bin`)
      expected.set(`parca-${i}.bin`, writeBigFile(p, each, 200 + i).sha256)
      paths.push(p)
    }

    const outcome = await runTransfer(lab.a, lab.b, paths, { timeoutMs: timeoutForBytes(total) })
    expectClean(outcome, lab)
    expect(outcome.receiverSummary.filesTransferred).toBe(4)
    expect(outcome.receiverSummary.bytesTransferred).toBe(total)

    for (const [name, sha] of expected) {
      expect(await hashFile(join(receiveRootFor(lab.b, lab.a), name)), `${name} bozulmuş`).toBe(sha)
    }
    // 4 dosya 4 kanala yayılmalı: her kanal iş görmüş olmalı.
    const perChannel = (lab.a.logsFor('closeAll').at(-1)?.data?.bytesPerChannel as number[]) ?? []
    expect(perChannel.filter((b) => b > 0).length, `kanallar dengesiz kullanıldı: ${JSON.stringify(perChannel)}`).toBe(4)
    expect(lab.a.maxRssMB()).toBeLessThan(600)
    expect(lab.b.maxRssMB()).toBeLessThan(600)
    console.log(`[büyük dosya] 4x512MB: ${(outcome.wallMs / 1000).toFixed(1)} sn, kanal dağılımı ${JSON.stringify(perChannel)}`)
  }, 1_800_000)
})

describe.runIf(process.env.QS_MEGA === '1')('20 GB çoklu dosya (QS_MEGA=1)', () => {
  it('5 × 4 GB dosyayı %100 eksiksiz ve sabit bellekle taşır', async (ctx) => {
    const each = 4 * GB
    const count = 5
    const total = each * count
    lab = await startLab({ name: 'Gonderen', stack: 'desktop', logLevel: 'info' }, { name: 'Alan', stack: 'desktop', logLevel: 'info' })
    if (!requireDisk(lab.dir, total, ctx)) return
    await ensureDiscovered(lab.a, lab.b, { requireBroadcast: true })

    const src = join(lab.dir, 'kaynak')
    mkdirSync(src, { recursive: true })
    const expected = new Map<string, string>()
    const paths: string[] = []
    const genStart = Date.now()
    for (let i = 0; i < count; i++) {
      const name = `mega-${i}.bin`
      const p = join(src, name)
      expected.set(name, writeBigFile(p, each, 400 + i).sha256)
      paths.push(p)
      console.log(`[20GB] üretildi ${name} (${((Date.now() - genStart) / 1000).toFixed(0)} sn)`)
    }

    const outcome = await runTransfer(lab.a, lab.b, paths, { timeoutMs: timeoutForBytes(total) })
    expectClean(outcome, lab)
    expect(outcome.senderSummary.filesTransferred, 'gönderilen dosya sayısı').toBe(count)
    expect(outcome.receiverSummary.filesTransferred, 'alınan dosya sayısı').toBe(count)
    expect(outcome.receiverSummary.bytesTransferred, 'alınan toplam bayt').toBe(total)
    expect(outcome.receiverSummary.errors).toEqual([])

    // %100 doğrulama: beş dosyanın da SHA-256'sı birebir tutmalı.
    for (const [name, sha] of expected) {
      const dest = join(receiveRootFor(lab.b, lab.a), name)
      expect(statSync(dest).size, `${name} boyutu farklı`).toBe(each)
      expect(await hashFile(dest), `${name} içeriği bozulmuş`).toBe(sha)
      rmSync(dest, { force: true })
      rmSync(join(src, name), { force: true })
    }

    const perChannel = (lab.a.logsFor('closeAll').at(-1)?.data?.bytesPerChannel as number[]) ?? []
    expect(perChannel.filter((b) => b > 0).length, `kanallar dengesiz: ${JSON.stringify(perChannel)}`).toBe(4)
    expect(lab.a.maxRssMB(), 'gönderici belleği 20 GB boyunca şişti').toBeLessThan(700)
    expect(lab.b.maxRssMB(), 'alıcı belleği 20 GB boyunca şişti').toBeLessThan(700)
    console.log(
      `[20GB] 5x4GB tamam: ${(outcome.wallMs / 1000).toFixed(1)} sn, ` +
        `${Math.round(total / 1024 / 1024 / (outcome.wallMs / 1000))} MB/s, ` +
        `RSS gönderen=${lab.a.maxRssMB()}MB alan=${lab.b.maxRssMB()}MB, kanallar=${JSON.stringify(perChannel)}`,
    )
  }, 5_400_000)
})

describe.runIf(HUGE)('64-bit sınırları (QS_HUGE=1)', () => {
  it('2 GB + 1 byte — 32-bit uzunluk taşmasını yakalar', async (ctx) => {
    const size = 2 * GB + 1
    lab = await startLab({ name: 'Gonderen', stack: 'desktop', logLevel: 'info' }, { name: 'Alan', stack: 'desktop', logLevel: 'info' })
    if (!requireDisk(lab.dir, size, ctx)) return
    await ensureDiscovered(lab.a, lab.b, { requireBroadcast: true })
    await measureSingleFile(lab, size, 301, 'iki-gb')
  }, 3_600_000)

  it('4 GB + 1 byte — 32-bit offset taşmasını yakalar', async (ctx) => {
    const size = 4 * GB + 1
    lab = await startLab({ name: 'Gonderen', stack: 'desktop', logLevel: 'info' }, { name: 'Alan', stack: 'desktop', logLevel: 'info' })
    if (!requireDisk(lab.dir, size, ctx)) return
    await ensureDiscovered(lab.a, lab.b, { requireBroadcast: true })
    await measureSingleFile(lab, size, 302, 'dort-gb')
  }, 3_600_000)

  it('mobil yığın 4 GB üstünde de doğru offset yazar', async (ctx) => {
    const size = 4 * GB + 1
    lab = await startLab({ name: 'Masaustu', stack: 'desktop', logLevel: 'info' }, { name: 'iPhone', stack: 'mobile', platform: 'ios', logLevel: 'info' })
    if (!requireDisk(lab.dir, size, ctx)) return
    await ensureDiscovered(lab.a, lab.b, { requireBroadcast: true })
    await measureSingleFile(lab, size, 303, 'dort-gb-mobil')
  }, 3_600_000)
})
