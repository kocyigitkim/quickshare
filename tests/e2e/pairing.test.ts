// Eşleşme ve oturum yaşam döngüsü: ilk kez manuel kod eşleşmesi, ardından
// token ile otomatik yeniden bağlanma, eşi unutma, çok turlu oturumlar.

import { describe, it, expect, afterEach } from 'vitest'
import { join } from 'node:path'
import { startLab, runTransfer, ensureDiscovered, type Lab, type PeerSpec } from '../harness/scenario.js'
import { buildTree } from '../harness/fixtures.js'
import { expectClean, expectTreeDelivered, expectLogged } from '../harness/expect.js'

let lab: Lab | null = null
afterEach(async () => {
  await lab?.dispose()
  lab = null
})

const DESKTOP = (name: string): PeerSpec => ({ name, stack: 'desktop' })
const IOS: PeerSpec = { name: 'iPhone', stack: 'mobile', platform: 'ios' }

describe('eşleşme yaşam döngüsü', () => {
  it('ilk aktarım manuel kod ile, ikincisi token ile otomatik bağlanır', async () => {
    lab = await startLab(DESKTOP('Gonderen'), DESKTOP('Alan'))
    await ensureDiscovered(lab.a, lab.b, { requireBroadcast: true })
    const src = join(lab.dir, 'kaynak')
    buildTree(src, { textFiles: { 'ilk.txt': 'bir' } })

    const first = await runTransfer(lab.a, lab.b, [join(src, 'ilk.txt')], { expectManual: true })
    expectClean(first, lab)
    expectLogged(lab.b, 'manual.codeIssued')
    expectLogged(lab.a, 'manual.codeReceived')

    // İkinci tur: artık güvenilen eş, kod sorulmamalı.
    buildTree(src, { textFiles: { 'ikinci.txt': 'iki' } })
    const second = await runTransfer(lab.a, lab.b, [join(src, 'ikinci.txt')], { expectManual: false })
    expectClean(second, lab)
    expect(second.pairingMode).toBe('auto')
    expectLogged(lab.a, 'startTransfer.dial')
    const dial = lab.a.logsFor('startTransfer.dial').at(-1)
    expect(dial?.data?.mode, 'ikinci tur otomatik yeniden bağlanma portunu kullanmalı').toBe('auto-reconnect')
  })

  it('kod her iki tarafta aynı gösterilir', async () => {
    lab = await startLab(DESKTOP('Gonderen'), DESKTOP('Alan'))
    await ensureDiscovered(lab.a, lab.b, { requireBroadcast: true })
    const src = join(lab.dir, 'kaynak')
    buildTree(src, { textFiles: { 'a.txt': 'x' } })
    // runTransfer, kodların eşleşmediği durumda hata fırlatır.
    const outcome = await runTransfer(lab.a, lab.b, [join(src, 'a.txt')], { expectManual: true })
    expectClean(outcome, lab)
    const issued = lab.b.logsFor('manual.codeIssued').at(-1)?.data?.code as string
    expect(issued).toMatch(/^\d{6}$/)
    expect(lab.a.logsFor('manual.codeReceived').at(-1)?.data?.code).toBe(issued)
  })

  it('mobil ↔ masaüstü arasında da güven kurulup tekrar kullanılır', async () => {
    lab = await startLab(IOS, DESKTOP('Masaustu'))
    await ensureDiscovered(lab.a, lab.b, { requireBroadcast: true })
    const src = join(lab.dir, 'kaynak')
    buildTree(src, { textFiles: { 'telefondan.txt': 'merhaba' } })

    const first = await runTransfer(lab.a, lab.b, [join(src, 'telefondan.txt')], { expectManual: true })
    expectClean(first, lab)
    const second = await runTransfer(lab.a, lab.b, [join(src, 'telefondan.txt')], { expectManual: false })
    expectClean(second, lab)
  })

  it('arka arkaya beş oturum port veya durum sızdırmaz', async () => {
    lab = await startLab(DESKTOP('Gonderen'), DESKTOP('Alan'))
    await ensureDiscovered(lab.a, lab.b, { requireBroadcast: true })
    const src = join(lab.dir, 'kaynak', 'tur')
    for (let i = 0; i < 5; i++) {
      buildTree(src, { files: { [`tur-${i}.bin`]: 3 * 1024 * 1024 } })
      const outcome = await runTransfer(lab.a, lab.b, [join(src, `tur-${i}.bin`)])
      expectClean(outcome, lab)
    }
    // Veri kanalı dinleyicileri sızsaydı sonraki turlar EADDRINUSE alırdı.
    expect(lab.b.logsFor('listen.failed').length, 'veri kanalı dinleyicisi sızdı (EADDRINUSE)').toBe(0)
    await expectTreeDelivered(src, lab, lab.a, lab.b, { subdir: '' })
  })
})
