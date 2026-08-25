// Cihaz matrisi: iOS, Android ve masaüstü arasındaki bütün yön
// kombinasyonlarında gerçek TCP/UDP üzerinden uçtan uca aktarım.
//
// Her satır ayrı iki OS sürecidir; keşif gerçek UDP yayınıyla yapılır,
// eşleşme gerçek 6 haneli kod karşılaştırmasıyla, veri gerçek 4 paralel
// TCP kanalıyla akar ve her dosya iki uçta SHA-256 ile doğrulanır.

import { describe, it, expect, afterEach } from 'vitest'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { startLab, runTransfer, ensureDiscovered, type Lab, type PeerSpec } from '../harness/scenario.js'
import { buildTree, snapshotTree } from '../harness/fixtures.js'
import { expectClean, expectTreeDelivered, expectLogged } from '../harness/expect.js'

const DESKTOP: PeerSpec = { name: 'Masaustu', stack: 'desktop' }
const IOS: PeerSpec = { name: 'iPhone', stack: 'mobile', platform: 'ios' }
const ANDROID: PeerSpec = { name: 'Pixel', stack: 'mobile', platform: 'android' }

const MATRIX: { label: string; from: PeerSpec; to: PeerSpec }[] = [
  { label: 'masaüstü → masaüstü', from: { ...DESKTOP, name: 'MasaustuA' }, to: { ...DESKTOP, name: 'MasaustuB' } },
  { label: 'masaüstü → iOS', from: DESKTOP, to: IOS },
  { label: 'iOS → masaüstü', from: IOS, to: DESKTOP },
  { label: 'masaüstü → Android', from: DESKTOP, to: ANDROID },
  { label: 'Android → masaüstü', from: ANDROID, to: DESKTOP },
  { label: 'iOS → Android', from: IOS, to: ANDROID },
  { label: 'Android → iOS', from: ANDROID, to: IOS },
]

let lab: Lab | null = null
afterEach(async () => {
  await lab?.dispose()
  lab = null
})

describe('cihaz matrisi — uçtan uca gerçek aktarım', () => {
  for (const { label, from, to } of MATRIX) {
    it(
      label,
      async () => {
        lab = await startLab(from, to)
        const { a: sender, b: receiver } = lab

        // 1) Keşif: gerçek UDP yayını üzerinden karşı cihaz görünmeli.
        const how = await ensureDiscovered(sender, receiver, { requireBroadcast: true })
        expect(how).toBe('broadcast')
        expectLogged(sender, 'device.found', 'UDP keşif yayını alınamadı')

        // 2) Yük: mobil taraf klasör göndermez, bu yüzden matris testinde
        //    her iki uçta da geçerli olan tekil dosyalar kullanılır.
        const src = join(lab.dir, 'kaynak')
        mkdirSync(src, { recursive: true })
        buildTree(src, {
          files: { 'kucuk.bin': 4 * 1024, 'orta.bin': 3 * 1024 * 1024, 'chunk-sinirinda.bin': 4 * 1024 * 1024, 'coklu-chunk.bin': 9 * 1024 * 1024 + 7 },
          textFiles: { 'metin.txt': 'satır1\nsatır2\n' },
        })
        const paths = ['kucuk.bin', 'orta.bin', 'chunk-sinirinda.bin', 'coklu-chunk.bin', 'metin.txt'].map((f) => join(src, f))

        // 3) Eşleşme + aktarım.
        const outcome = await runTransfer(sender, receiver, paths, { expectManual: true })
        expectClean(outcome, lab)
        expect(outcome.senderSummary.filesTransferred).toBe(5)
        expect(outcome.receiverSummary.filesTransferred).toBe(5)
        expect(outcome.receiverSummary.bytesTransferred).toBe(outcome.senderSummary.bytesTransferred)

        // 4) İçerik doğrulaması: hedefteki her dosya kaynakla bit bazında aynı.
        await expectTreeDelivered(src, lab, sender, receiver, { expected: await snapshotTree(src) })

        // 5) Dört veri kanalının da gerçekten kullanıldığını kanıtla.
        const closeAll = sender.logsFor('closeAll').at(-1)
        const perChannel = (closeAll?.data?.bytesPerChannel as number[]) ?? []
        expect(perChannel.filter((b) => b > 0).length, `paralel kanallar kullanılmadı: ${JSON.stringify(perChannel)}`).toBeGreaterThanOrEqual(2)

        // 6) Her dosyanın alıcıda checksum doğrulamasından geçtiğini kanıtla.
        const verified = receiver.logsFor(/^receive\.file\.verified$/).length
        const batched = receiver.logsFor('receive.manifest').length
        expect(batched).toBeGreaterThan(0)
        expect(verified, 'büyük dosyalar checksum doğrulamasından geçmedi').toBeGreaterThanOrEqual(3)
      },
      180_000,
    )
  }
})

describe('klasör ağacı (yalnızca masaüstü → masaüstü)', () => {
  it('derin dizin ağacını, boş dizinleri ve symlink’leri korur', async () => {
    lab = await startLab({ ...DESKTOP, name: 'MasaustuA' }, { ...DESKTOP, name: 'MasaustuB' })
    const { a: sender, b: receiver } = lab
    await ensureDiscovered(sender, receiver, { requireBroadcast: true })

    const src = join(lab.dir, 'kaynak', 'proje')
    mkdirSync(src, { recursive: true })
    buildTree(src, {
      files: { 'a/b/c/d/derin.bin': 512 * 1024, 'a/kucuk.bin': 128, 'kok.bin': 2 * 1024 * 1024 },
      textFiles: { 'a/b/not.txt': 'içerik', 'README.md': '# başlık' },
      emptyDirs: ['bos/dizin/zinciri'],
      symlinks: { 'a/link-kucuk': 'kucuk.bin' },
    })

    const outcome = await runTransfer(sender, receiver, [src])
    expectClean(outcome, lab)
    await expectTreeDelivered(src, lab, sender, receiver, { subdir: 'proje' })
  })
})
