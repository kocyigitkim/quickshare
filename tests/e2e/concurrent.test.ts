// Aynı anda birden fazla göndericiden gelen aktarım.
//
// Veri kanalları eskiden SABİT portlara (kontrol portu + 10..13) bağlanıyordu.
// İki eş aynı alıcıya aynı anda gönderdiğinde ikinci oturumun `acceptAll`'ı
// EADDRINUSE ile düşüyor, kullanıcı ham bir Node hatası görüyor ve yeniden
// bağlanma da denenmiyordu. Portlar artık oturum başına işletim sistemi
// tarafından atanıp 'paired' ack'inde bildiriliyor.

import { describe, it, expect, afterEach } from 'vitest'
import { mkdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { startPeers, runTransfer, ensureDiscovered, receiveRootFor } from '../harness/scenario.js'
import { buildTree, snapshotTree, diffTrees, isDiffEmpty, describeDiff } from '../harness/fixtures.js'
import type { Peer } from '../harness/peer.js'

let lab: { peers: Peer[]; dir: string; diagnostics(): string; dispose(): Promise<void> } | null = null
afterEach(async () => {
  await lab?.dispose()
  lab = null
})

describe('eşzamanlı gelen aktarımlar', () => {
  it('iki gönderici aynı alıcıya aynı anda gönderebilir', async () => {
    lab = await startPeers([
      { name: 'Alan', stack: 'desktop' },
      { name: 'GonderenA', stack: 'desktop' },
      { name: 'GonderenB', stack: 'desktop' },
    ])
    const [receiver, senderA, senderB] = lab.peers
    await ensureDiscovered(senderA, receiver, { requireBroadcast: true })
    await ensureDiscovered(senderB, receiver, { requireBroadcast: true })

    const srcA = join(lab.dir, 'kaynakA')
    const srcB = join(lab.dir, 'kaynakB')
    mkdirSync(srcA, { recursive: true })
    mkdirSync(srcB, { recursive: true })
    buildTree(srcA, { files: { 'a-buyuk.bin': 40 * 1024 * 1024 }, textFiles: { 'a-not.txt': 'A' } })
    buildTree(srcB, { files: { 'b-buyuk.bin': 40 * 1024 * 1024 }, textFiles: { 'b-not.txt': 'B' } })

    // 1. tur: güven kur (manuel kod). Sırayla, çünkü test edilen şey bu değil.
    await runTransfer(senderA, receiver, [join(srcA, 'a-not.txt')], { expectManual: true })
    await runTransfer(senderB, receiver, [join(srcB, 'b-not.txt')], { expectManual: true })

    // 2. tur: İKİSİ BİRDEN, aynı anda. Eski sabit port şemasında bu
    // deterministik olarak EADDRINUSE üretiyordu.
    const [outA, outB] = await Promise.all([
      runTransfer(senderA, receiver, [join(srcA, 'a-buyuk.bin')], { expectManual: false, timeoutMs: 120_000 }),
      runTransfer(senderB, receiver, [join(srcB, 'b-buyuk.bin')], { expectManual: false, timeoutMs: 120_000 }),
    ])

    expect([...outA.senderSummary.errors, ...outA.receiverSummary.errors], `A aktarımı hata verdi\n${lab.diagnostics()}`).toEqual([])
    expect([...outB.senderSummary.errors, ...outB.receiverSummary.errors], `B aktarımı hata verdi\n${lab.diagnostics()}`).toEqual([])

    // Hiçbir eşte port çakışması loglanmamalı.
    for (const peer of lab.peers) {
      const collisions = peer.logsFor('listen.failed')
      expect(collisions.length, `${peer.options.name}: port çakışması\n${collisions.map((c) => JSON.stringify(c.err)).join('\n')}`).toBe(0)
    }

    // İki göndericinin dosyaları da hedefte, bozulmadan durmalı.
    for (const [sender, src, name] of [
      [senderA, srcA, 'a-buyuk.bin'],
      [senderB, srcB, 'b-buyuk.bin'],
    ] as const) {
      const destRoot = receiveRootFor(receiver, sender)
      expect(existsSync(join(destRoot, name)), `${name} teslim edilmedi`).toBe(true)
      const expected = await snapshotTree(src)
      const actual = await snapshotTree(destRoot)
      const diff = diffTrees(expected, actual)
      expect(isDiffEmpty(diff), `${name} içeriği bozuk:\n${describeDiff(diff)}`).toBe(true)
    }
  }, 300_000)

  it('veri kanalı portları oturum başına farklı ve sabit aralıkta değil', async () => {
    lab = await startPeers([
      { name: 'Alan', stack: 'desktop' },
      { name: 'Gonderen', stack: 'desktop' },
    ])
    const [receiver, sender] = lab.peers
    await ensureDiscovered(sender, receiver, { requireBroadcast: true })
    const src = join(lab.dir, 'kaynak')
    buildTree(src, { textFiles: { 'x.txt': 'x' } })

    await runTransfer(sender, receiver, [join(src, 'x.txt')], { expectManual: true })
    await runTransfer(sender, receiver, [join(src, 'x.txt')], { expectManual: false })

    const acceptRuns = receiver.logsFor('acceptAll.done').map((r) => (r.data?.ports as number[]) ?? [])
    expect(acceptRuns.length, 'alıcı iki oturumda da veri portu açmalıydı').toBeGreaterThanOrEqual(2)
    for (const ports of acceptRuns) {
      expect(ports).toHaveLength(4)
      // Sabit kontrol portu + 10..13 şemasına DÖNMEMELİ.
      const fixed = [receiver.options.portBase + 10, receiver.options.portBase + 11, receiver.options.portBase + 12, receiver.options.portBase + 13]
      expect(ports, 'portlar hâlâ sabit aralıktan geliyor').not.toEqual(fixed)
      expect(new Set(ports).size, 'aynı port iki kez atanmış').toBe(4)
    }
    // İki oturum aynı portları paylaşmamalı.
    expect(acceptRuns[0].join(), 'iki oturum aynı portları kullandı').not.toBe(acceptRuns[1].join())
  }, 180_000)
})
