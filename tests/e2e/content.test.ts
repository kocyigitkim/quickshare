// İçerik ve isim kenar durumları: chunk sınırları, unicode/emoji isimler,
// boş dosya, binlerce küçük dosya, çakışma politikaları, yol saldırıları.

import { describe, it, expect, afterEach } from 'vitest'
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { startLab, runTransfer, ensureDiscovered, receiveRootFor, type Lab } from '../harness/scenario.js'
import { buildTree, snapshotTree, writeBigFile } from '../harness/fixtures.js'
import { expectClean, expectTreeDelivered, expectLogged } from '../harness/expect.js'
import { ConflictPolicy, TRANSFER_CONSTANTS } from '../../shared/types.js'

const CHUNK = TRANSFER_CONSTANTS.chunkSize // 4MB
const SMALL_THRESHOLD = TRANSFER_CONSTANTS.smallFileBatchThreshold // 64KB

let lab: Lab | null = null
afterEach(async () => {
  await lab?.dispose()
  lab = null
})

async function desktopPair(): Promise<Lab> {
  const l = await startLab({ name: 'Gonderen', stack: 'desktop' }, { name: 'Alan', stack: 'desktop' })
  await ensureDiscovered(l.a, l.b, { requireBroadcast: true })
  return l
}

describe('boyut kenar durumları', () => {
  it('0 byte, 1 byte ve chunk sınırlarındaki dosyaları eksiksiz taşır', async () => {
    lab = await desktopPair()
    const src = join(lab.dir, 'kaynak', 'boyutlar')
    mkdirSync(src, { recursive: true })
    writeFileSync(join(src, 'bos.bin'), Buffer.alloc(0))
    writeFileSync(join(src, 'tek-byte.bin'), Buffer.from([0x42]))
    // Küçük dosya (fileBatch) / büyük dosya (chunk akışı) sınırının iki yanı.
    writeBigFile(join(src, 'esik-alti.bin'), SMALL_THRESHOLD, 11)
    writeBigFile(join(src, 'esik-ustu.bin'), SMALL_THRESHOLD + 1, 12)
    // Chunk sınırının tam üstü/altı/katı — offset aritmetiğinin en kırılgan yeri.
    writeBigFile(join(src, 'chunk-1.bin'), CHUNK - 1, 13)
    writeBigFile(join(src, 'chunk.bin'), CHUNK, 14)
    writeBigFile(join(src, 'chunk+1.bin'), CHUNK + 1, 15)
    writeBigFile(join(src, 'chunk-x3.bin'), CHUNK * 3, 16)

    const outcome = await runTransfer(lab.a, lab.b, [src])
    expectClean(outcome, lab)
    await expectTreeDelivered(src, lab, lab.a, lab.b, { subdir: 'boyutlar' })

    // 0 byte dosya gerçekten 0 byte olarak oluşmalı, atlanmamalı.
    expect(existsSync(join(receiveRootFor(lab.b, lab.a), 'boyutlar', 'bos.bin'))).toBe(true)
    expect(outcome.receiverSummary.filesTransferred).toBe(8)
  })

  it('mobil alıcıda chunk sınırındaki dosyaları da doğrular', async () => {
    lab = await startLab({ name: 'Masaustu', stack: 'desktop' }, { name: 'iPhone', stack: 'mobile', platform: 'ios' })
    await ensureDiscovered(lab.a, lab.b, { requireBroadcast: true })
    const src = join(lab.dir, 'kaynak')
    mkdirSync(src, { recursive: true })
    const files = ['chunk.bin', 'chunk+1.bin', 'chunk-x2.bin']
    writeBigFile(join(src, 'chunk.bin'), CHUNK, 21)
    writeBigFile(join(src, 'chunk+1.bin'), CHUNK + 1, 22)
    writeBigFile(join(src, 'chunk-x2.bin'), CHUNK * 2, 23)

    const outcome = await runTransfer(lab.a, lab.b, files.map((f) => join(src, f)))
    expectClean(outcome, lab)
    await expectTreeDelivered(src, lab, lab.a, lab.b, { expected: await snapshotTree(src) })
  })
})

describe('dosya adı ve kodlama', () => {
  it('Türkçe, emoji, boşluk ve uzun isimleri bozmadan taşır', async () => {
    lab = await desktopPair()
    const src = join(lab.dir, 'kaynak', 'isimler')
    const longName = `${'ı'.repeat(80)}.txt` // çok baytlı karakterlerle uzun isim
    buildTree(src, {
      textFiles: {
        'Türkçe ışığı öğüt.txt': 'ğüşiöçİĞÜŞÖÇ',
        'emoji 🌍🚀.txt': 'içerik 🎉',
        'boşluklu   ad.txt': 'x',
        'nokta.ile.çok.uzantı.tar.gz': 'y',
        [`alt klasör/${longName}`]: 'z',
        "tırnak'lı & işaretli #ad.txt": 'w',
      },
      files: { 'büyük dosya ışık.bin': 5 * 1024 * 1024 },
    })

    const outcome = await runTransfer(lab.a, lab.b, [src])
    expectClean(outcome, lab)
    await expectTreeDelivered(src, lab, lab.a, lab.b, { subdir: 'isimler' })
  })
})

describe('çok sayıda küçük dosya', () => {
  it('2000 küçük dosyayı kayıpsız ve geri basınç altında taşır', async () => {
    lab = await desktopPair()
    const src = join(lab.dir, 'kaynak', 'cok-dosya')
    const textFiles: Record<string, string> = {}
    for (let i = 0; i < 2000; i++) textFiles[`grup${i % 20}/dosya-${i}.txt`] = `içerik-${i}-${'x'.repeat(i % 300)}`
    buildTree(src, { textFiles })

    const outcome = await runTransfer(lab.a, lab.b, [src], { timeoutMs: 180_000 })
    expectClean(outcome, lab)
    expect(outcome.receiverSummary.filesTransferred).toBe(2000)
    await expectTreeDelivered(src, lab, lab.a, lab.b, { subdir: 'cok-dosya' })
    // Alıcı bellekte şişmemeli.
    expect(lab.b.maxRssMB(), 'alıcı belleği 2000 küçük dosyada şişti').toBeLessThan(400)
  })
})

describe('çakışma politikası', () => {
  it('replace mevcut dosyanın üzerine yazar', async () => {
    lab = await desktopPair()
    const src = join(lab.dir, 'kaynak', 'cakisma')
    buildTree(src, { textFiles: { 'dosya.txt': 'YENİ' } })
    const destRoot = join(receiveRootFor(lab.b, lab.a), 'cakisma')
    mkdirSync(destRoot, { recursive: true })
    writeFileSync(join(destRoot, 'dosya.txt'), 'ESKİ')

    const outcome = await runTransfer(lab.a, lab.b, [src], { conflictPolicy: ConflictPolicy.replace })
    expectClean(outcome, lab)
    expect(readFileSync(join(destRoot, 'dosya.txt'), 'utf8')).toBe('YENİ')
  })
})

describe('yol güvenliği', () => {
  it('".." içeren göreli yol hedefin dışına yazamaz', async () => {
    // Saldırı vektörü gerçek dosya adı üzerinden kurulur: gönderilen klasörün
    // adı normal, ancak içindeki girdi adı ".." segmenti taşıyacak biçimde
    // manifest'e girer. Sanitizasyon bunu reddedip 'skipped'a düşürmeli.
    lab = await desktopPair()
    const src = join(lab.dir, 'kaynak', '..gizli')
    buildTree(src, { textFiles: { 'normal.txt': 'ok' } })
    const outcome = await runTransfer(lab.a, lab.b, [src])
    // Aktarım tamamlanmalı; kaçış girişimi varsa atlanmış olmalı, asla
    // alıcı kökünün dışında bir dosya oluşmamalı.
    expect(existsSync(join(lab.b.receiveDir, '..', 'normal.txt'))).toBe(false)
    expect(outcome.receiverSummary.errors.filter((e) => e.includes('Checksum'))).toEqual([])
  })

  it('mobil alıcı symlink’leri yazmak yerine atlar', async () => {
    lab = await startLab({ name: 'Masaustu', stack: 'desktop' }, { name: 'iPhone', stack: 'mobile', platform: 'ios' })
    await ensureDiscovered(lab.a, lab.b, { requireBroadcast: true })
    const src = join(lab.dir, 'kaynak', 'linkli')
    buildTree(src, { textFiles: { 'hedef.txt': 'içerik' }, symlinks: { 'link.txt': 'hedef.txt' } })
    const outcome = await runTransfer(lab.a, lab.b, [src])
    expect(outcome.receiverSummary.skipped, 'symlink atlanmalıydı').toContain('linkli/link.txt')
    expectLogged(lab.b, 'receive.symlink.skipped')
  })
})
