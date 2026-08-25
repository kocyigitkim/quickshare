// Oturum tabanlı "kaldığı yerden devam".
//
// Senaryo: büyük bir aktarım ortasında bağlantı kopar. Gönderici oturumu
// hatırlar, güvenilen eşe otomatik yeniden bağlanır ve alıcının bildirdiği
// devam noktasından sürdürür. Beklenenler:
//   - hiçbir bayt sıfırdan tekrar gönderilmez (ölçülür),
//   - hedefte doğrulanmamış dosya hiç görünmez (.qspart ile yazılır),
//   - aktarım sonunda checksum birebir tutar,
//   - oturum kaydı ve yarım dosyalar temizlenir.

import { describe, it, expect, afterEach } from 'vitest'
import { mkdirSync, existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { startLab, runTransfer, ensureDiscovered, receiveRootFor, type Lab, type PeerSpec } from '../harness/scenario.js'
import { buildTree, writeBigFile, hashFile } from '../harness/fixtures.js'
import { ConflictPolicy, TRANSFER_CONSTANTS } from '../../shared/types.js'
import type { Peer } from '../harness/peer.js'

const MB = 1024 * 1024

let lab: Lab | null = null
afterEach(async () => {
  await lab?.dispose()
  lab = null
})

const DESKTOP = (name: string): PeerSpec => ({ name, stack: 'desktop', logLevel: 'debug' })
const IOS: PeerSpec = { name: 'iPhone', stack: 'mobile', platform: 'ios', logLevel: 'debug' }

/** Güveni kurar (ilk manuel eşleşme) — sonraki turlar sessiz otomatik bağlanır. */
async function establishTrust(l: Lab): Promise<void> {
  const warmup = join(l.dir, 'warmup')
  buildTree(warmup, { textFiles: { 'merhaba.txt': 'ilk tur' } })
  const first = await runTransfer(l.a, l.b, [join(warmup, 'merhaba.txt')], { expectManual: true })
  expect(first.senderSummary.errors, 'güven kurulurken hata').toEqual([])
}

/**
 * Aktarım belirli bir yüzdeye ulaşınca alıcının veri kanallarını düşürür.
 * Sabit bir gecikme yerine ilerlemeye bağlanır: hızlı bir yığında aktarım
 * kesinti komutu ulaşmadan bitebilir ve test kesintiyi hiç ölçemez.
 */
async function killAtProgress(sender: Peer, receiver: Peer, pct: number): Promise<void> {
  await sender.waitFor(
    () => sender.logsFor('send.file.progress').some((r) => Number(r.data?.pct ?? 0) >= pct),
    120_000,
    `gönderimin %${pct} seviyesine ulaşması`,
  )
  await receiver.send({ cmd: 'killDataChannels' })
}

/** Alıcının bir dosyayı doğrulayıp nihai adına taşımasını bekler. */
async function waitVerified(receiver: Peer, path: string, timeoutMs: number): Promise<void> {
  await receiver.waitFor(
    () => receiver.logsFor('receive.file.verified').some((r) => r.data?.path === path),
    timeoutMs,
    `alıcının '${path}' dosyasını doğrulaması`,
  )
}

/** peerId'si verilen oturum terminal duruma varana kadar bekler. */
async function waitTerminal(peer: Peer, peerId: string, timeoutMs: number): Promise<string> {
  await peer.waitFor(
    () => {
      const s = peer.sessions.find((x) => x.peerId === peerId)
      return Boolean(s && (s.state === 'closed' || s.state === 'failed'))
    },
    timeoutMs,
    'oturumun terminal duruma varması',
  )
  return peer.sessions.find((x) => x.peerId === peerId)!.state
}

describe('kaldığı yerden devam (resume)', () => {
  it('veri kanalları kopunca otomatik yeniden bağlanıp kalınan noktadan sürdürür', async () => {
    lab = await startLab(DESKTOP('Gonderen'), DESKTOP('Alan'))
    await ensureDiscovered(lab.a, lab.b, { requireBroadcast: true })
    await establishTrust(lab)

    const src = join(lab.dir, 'kaynak')
    mkdirSync(src, { recursive: true })
    // Kesintinin ölçülebilir bir pencerede gerçekleşmesi için yeterince büyük.
    const size = 1500 * MB
    const expectedSha = writeBigFile(join(src, 'buyuk.bin'), size, 900).sha256

    const { peerId } = await lab.a.send<{ peerId: string }>({
      cmd: 'startTransfer',
      targetIdentityId: lab.b.identityId,
      paths: [join(src, 'buyuk.bin')],
      conflictPolicy: ConflictPolicy.replace,
    })

    // Aktarımın ortasında (yaklaşık %30) kanalları düşür.
    await killAtProgress(lab.a, lab.b, 30)

    // Gönderici oturumu hatırlayıp yeniden bağlanmalı.
    await lab.a.waitFor(() => lab!.a.logsFor('resume.scheduled').length > 0, 60_000, 'yeniden bağlanma zamanlanması')
    const state = await waitTerminal(lab.a, peerId, 180_000)
    expect(state, `oturum başarısız bitti\n${lab.diagnostics()}`).toBe('closed')
    // Gönderici bitti ≠ dosya hedefte hazır: alıcı hâlâ checksum doğrulayıp
    // .qspart'ı nihai adına taşıyor olabilir.
    await waitVerified(lab.b, 'buyuk.bin', 120_000)

    // Alıcı devam noktasını bildirmiş olmalı ve gönderici oradan sürmeli.
    const offered = lab.b.logsFor('resume.offered')
    expect(offered.length, `alıcı devam noktası bildirmedi\n${lab.b.formatDiagnostics(40)}`).toBeGreaterThan(0)
    const resumedBegin = lab.a.logsFor('send.file.begin').filter((r) => Number(r.data?.resumeFrom ?? 0) > 0)
    expect(resumedBegin.length, `gönderici sıfırdan başladı (devam noktası kullanılmadı)\n${lab.a.formatDiagnostics(40)}`).toBeGreaterThan(0)
    const resumeFrom = Number(resumedBegin[0].data?.resumeFrom)
    expect(resumeFrom, 'devam noktası 0 ile dosya boyutu arasında olmalı').toBeGreaterThan(0)
    expect(resumeFrom).toBeLessThan(size)

    // Toplam gönderilen ham bayt, dosya boyutu + tekrar edilen küçük bir
    // pay kadar olmalı — sıfırdan tekrar gönderilmiş olmamalı.
    const sentBytes = lab.a
      .logsFor('send.file.end')
      .filter((r) => r.data?.path === 'buyuk.bin')
      .reduce((sum, r) => sum + Number(r.data?.sentBytes ?? 0), 0)
    expect(sentBytes, `dosya sıfırdan tekrar gönderilmiş (${sentBytes} bayt)`).toBeLessThan(size * 1.5)

    // Sonuç: hedefte doğru dosya, doğru checksum, yarım dosya artığı yok.
    const destRoot = receiveRootFor(lab.b, lab.a)
    const dest = join(destRoot, 'buyuk.bin')
    expect(existsSync(dest), `hedef dosya oluşmadı\n${lab.diagnostics()}`).toBe(true)
    expect(statSync(dest).size).toBe(size)
    expect(await hashFile(dest), 'devam eden aktarımın içeriği bozuk').toBe(expectedSha)
    const leftovers = readdirSync(destRoot).filter((f) => f.endsWith(TRANSFER_CONSTANTS.partSuffix))
    expect(leftovers, `yarım (.qspart) dosya temizlenmedi: ${leftovers.join(', ')}`).toEqual([])
  }, 600_000)

  it('çok dosyalı aktarımda tamamlanmış dosyalar tekrar gönderilmez', async () => {
    lab = await startLab(DESKTOP('Gonderen'), DESKTOP('Alan'))
    await ensureDiscovered(lab.a, lab.b, { requireBroadcast: true })
    await establishTrust(lab)

    const src = join(lab.dir, 'kaynak')
    mkdirSync(src, { recursive: true })
    const each = 120 * MB
    const shas = new Map<string, string>()
    const paths: string[] = []
    for (let i = 0; i < 5; i++) {
      const name = `parca-${i}.bin`
      shas.set(name, writeBigFile(join(src, name), each, 910 + i).sha256)
      paths.push(join(src, name))
    }

    const { peerId } = await lab.a.send<{ peerId: string }>({
      cmd: 'startTransfer',
      targetIdentityId: lab.b.identityId,
      paths,
      conflictPolicy: ConflictPolicy.replace,
    })

    // En az bir dosya tamamlanıp doğrulandıktan sonra kopar.
    await lab.b.waitFor(() => lab!.b.logsFor('receive.file.verified').length >= 1, 60_000, 'ilk dosyanın doğrulanması')
    await lab.b.send({ cmd: 'killDataChannels' })

    await lab.a.waitFor(() => lab!.a.logsFor('resume.scheduled').length > 0, 60_000, 'yeniden bağlanma zamanlanması')
    const state = await waitTerminal(lab.a, peerId, 300_000)
    expect(state, `oturum başarısız bitti\n${lab.diagnostics()}`).toBe('closed')
    for (const name of shas.keys()) await waitVerified(lab.b, name, 120_000)

    // Tamamlanmış dosyalar ikinci turda hiç gönderilmemeli.
    const skipped = lab.a.logsFor('send.file.alreadyDone')
    expect(skipped.length, `tamamlanmış dosyalar tekrar gönderildi\n${lab.a.formatDiagnostics(50)}`).toBeGreaterThan(0)

    const destRoot = receiveRootFor(lab.b, lab.a)
    for (const [name, sha] of shas) {
      const dest = join(destRoot, name)
      expect(existsSync(dest), `${name} teslim edilmedi`).toBe(true)
      expect(await hashFile(dest), `${name} bozuk`).toBe(sha)
    }
    expect(readdirSync(destRoot).filter((f) => f.endsWith(TRANSFER_CONSTANTS.partSuffix))).toEqual([])
  }, 900_000)

  it('mobil alıcı da kaldığı yerden devam eder', async () => {
    lab = await startLab(DESKTOP('Masaustu'), IOS)
    await ensureDiscovered(lab.a, lab.b, { requireBroadcast: true })
    await establishTrust(lab)

    const src = join(lab.dir, 'kaynak')
    mkdirSync(src, { recursive: true })
    const size = 1500 * MB
    const expectedSha = writeBigFile(join(src, 'buyuk.bin'), size, 920).sha256

    const { peerId } = await lab.a.send<{ peerId: string }>({
      cmd: 'startTransfer',
      targetIdentityId: lab.b.identityId,
      paths: [join(src, 'buyuk.bin')],
      conflictPolicy: ConflictPolicy.replace,
    })
    await killAtProgress(lab.a, lab.b, 30)

    await lab.a.waitFor(() => lab!.a.logsFor('resume.scheduled').length > 0, 60_000, 'yeniden bağlanma zamanlanması')
    const state = await waitTerminal(lab.a, peerId, 300_000)
    expect(state, `oturum başarısız bitti\n${lab.diagnostics()}`).toBe('closed')
    await waitVerified(lab.b, 'buyuk.bin', 120_000)

    const dest = join(receiveRootFor(lab.b, lab.a), 'buyuk.bin')
    expect(existsSync(dest), `mobil hedefte dosya yok\n${lab.diagnostics()}`).toBe(true)
    expect(await hashFile(dest), 'mobil tarafta devam eden aktarım bozuk').toBe(expectedSha)
    expect(lab.b.logsFor('resume.offered').length, 'mobil alıcı devam noktası bildirmedi').toBeGreaterThan(0)
  }, 600_000)

  it('kullanıcı iptali sürdürülebilir sayılmaz: oturum ve yarım dosyalar silinir', async () => {
    lab = await startLab(DESKTOP('Gonderen'), DESKTOP('Alan'))
    await ensureDiscovered(lab.a, lab.b, { requireBroadcast: true })
    await establishTrust(lab)

    const src = join(lab.dir, 'kaynak')
    mkdirSync(src, { recursive: true })
    writeBigFile(join(src, 'buyuk.bin'), 1500 * MB, 930)

    const { peerId } = await lab.a.send<{ peerId: string }>({
      cmd: 'startTransfer',
      targetIdentityId: lab.b.identityId,
      paths: [join(src, 'buyuk.bin')],
      conflictPolicy: ConflictPolicy.replace,
    })
    await lab.a.waitFor(
      () => lab!.a.logsFor('send.file.progress').some((r) => Number(r.data?.pct ?? 0) >= 20),
      60_000,
      'gönderimin %20 seviyesine ulaşması',
    )
    await lab.a.send({ cmd: 'cancelTransfer', peerId })

    // İptalden sonra yeniden bağlanma DENENMEMELİ.
    await new Promise((r) => setTimeout(r, 3000))
    expect(lab.a.logsFor('resume.scheduled').length, 'iptal sonrası yeniden bağlanma denendi').toBe(0)

    const destRoot = receiveRootFor(lab.b, lab.a)
    const leftovers = existsSync(destRoot) ? readdirSync(destRoot) : []
    expect(leftovers.filter((f) => f.startsWith('buyuk.bin')), `iptalden sonra artık kaldı: ${leftovers.join(', ')}`).toEqual([])
  }, 300_000)
})
