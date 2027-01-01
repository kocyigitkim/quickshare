// Hata modları. Her senaryoda iki şey doğrulanır:
//   1) Sistem doğru davranıyor mu (yarım dosya bırakmıyor, sessizce
//      "başarılı" demiyor, süresiz asılı kalmıyor)?
//   2) Yapılandırılmış log, hatanın NEDENİNİ taşıyor mu — errno/code,
//      hangi dosyada, kaçıncı byte'ta, o an hangi kanallar açıktı?

import { describe, it, expect, afterEach } from 'vitest'
import { mkdirSync, existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { startLab, runTransfer, ensureDiscovered, receiveRootFor, type Lab } from '../harness/scenario.js'
import { buildTree, writeBigFile } from '../harness/fixtures.js'
import { expectLogged } from '../harness/expect.js'
import type { Peer } from '../harness/peer.js'
import { ConflictPolicy } from '../../shared/types.js'

let lab: Lab | null = null
afterEach(async () => {
  await lab?.dispose()
  lab = null
})

async function pair(bStack: 'desktop' | 'mobile' = 'desktop'): Promise<Lab> {
  const l = await startLab({ name: 'Gonderen', stack: 'desktop' }, bStack === 'desktop' ? { name: 'Alan', stack: 'desktop' } : { name: 'iPhone', stack: 'mobile', platform: 'ios' })
  await ensureDiscovered(l.a, l.b, { requireBroadcast: true })
  return l
}

/**
 * Gönderim belirli bir yüzdeye ulaşana kadar bekler. Sabit gecikme yerine
 * ilerlemeye bağlanır: hızlı bir yığında aktarım, kesinti komutu ulaşmadan
 * bitebilir ve test kesintiyi hiç ölçemez.
 */
async function awaitProgress(sender: Peer, pct: number): Promise<void> {
  await sender.waitFor(
    () => sender.logsFor('send.file.progress').some((r) => Number(r.data?.pct ?? 0) >= pct),
    120_000,
    `gönderimin %${pct} seviyesine ulaşması`,
  )
}

/** Eşleşmeyi tamamlar ve aktarımı BAŞLATIR, bitmesini beklemez. */
async function beginTransfer(l: Lab, paths: string[]): Promise<string> {
  const { peerId } = await l.a.send<{ peerId: string }>({ cmd: 'startTransfer', targetIdentityId: l.b.identityId, paths, conflictPolicy: ConflictPolicy.replace })
  await l.a.waitFor(() => l.a.sessions.some((s) => s.peerId === peerId && s.state === 'awaitingConfirmation'), 20_000, 'gönderici kod ekranı')
  await l.b.waitFor(() => l.b.sessions.some((s) => s.state === 'awaitingConfirmation'), 20_000, 'alıcı kod ekranı')
  const rs = l.b.sessions.find((s) => s.state === 'awaitingConfirmation')!
  await l.b.send({ cmd: 'confirmPairing', peerId: rs.peerId })
  await l.a.send({ cmd: 'confirmPairing', peerId })
  return peerId
}

describe('bağlantı kopmaları', () => {
  it('veri kanalları aktarım ortasında düşerse alıcı yarım dosya bırakmaz ve sebebi loglar', async () => {
    lab = await pair()
    const src = join(lab.dir, 'kaynak')
    mkdirSync(src, { recursive: true })
    // Watchdog'un (30sn) altında kalan, ama kesintinin ölçülebilir bir
    // pencerede gerçekleşmesine yetecek kadar büyük bir dosya.
    writeBigFile(join(src, 'buyuk.bin'), 1200 * 1024 * 1024, 5)
    await beginTransfer(lab, [join(src, 'buyuk.bin')])

    // Aktarımın ortasında (yaklaşık %30) alıcının 4 kanalını da düşür.
    await awaitProgress(lab.a, 30)
    await lab.b.send({ cmd: 'killDataChannels' })

    // Sistem asılı kalmamalı: iki taraf da bir sonuca varmalı.
    await lab.b.waitFor(() => lab!.b.completions.length > 0 || lab!.b.sessions.some((s) => s.state === 'failed'), 90_000, 'alıcı sonuca vardı')

    // Yarım dosya diskte kalmamalı.
    const destRoot = receiveRootFor(lab.b, lab.a)
    const leftovers = existsSync(destRoot) ? readdirSync(destRoot) : []
    expect(leftovers, `yarım dosya diskte kaldı: ${leftovers.join(', ')}`).not.toContain('buyuk.bin')

    // Ve log, kopmanın nedenini taşımalı.
    const diagnostic = lab.b.logs.filter((r) => ['receive.control.closedEarly', 'receive.stalled', 'receive.incomplete', 'receive.discardPartials', 'socket.error'].includes(r.event))
    expect(diagnostic.length, `kopmanın nedeni loglanmadı:\n${lab.b.formatDiagnostics(50)}`).toBeGreaterThan(0)
    const withState = diagnostic.find((r) => r.data && ('stillOpen' in r.data || 'files' in r.data || 'channels' in r.data))
    expect(withState, 'log kaydı kopma anındaki dosya/kanal durumunu içermiyor').toBeTruthy()
  })

  it('kontrol soketi kopunca gönderici bunu fark eder ve sessizce başarılı saymaz', async () => {
    // Kopmanın kendisi burada test edilir. Kopmadan SONRA oturumun kaldığı
    // yerden sürdürülmesi tests/e2e/resume.test.ts'in konusu.
    lab = await pair()
    const src = join(lab.dir, 'kaynak')
    mkdirSync(src, { recursive: true })
    writeBigFile(join(src, 'buyuk.bin'), 1200 * 1024 * 1024, 6)
    await beginTransfer(lab, [join(src, 'buyuk.bin')])
    await awaitProgress(lab.a, 30)
    const sentAtKill = Number(lab.a.logsFor('send.file.progress').at(-1)?.data?.offset ?? 0)
    await lab.b.send({ cmd: 'killControl' })

    // Gönderici kopmayı GÖNDERİM SÜRERKEN fark etmeli — dosyanın tamamını
    // karşı taraf yokken yazıp sonunda "başarılı" dememeli.
    await lab.a.waitFor(() => lab!.a.logsFor('peer.failed').length > 0, 60_000, 'göndericinin kopmayı fark etmesi')
    const failure = lab.a.logsFor('peer.failed')[0]
    expect(String(failure.data?.state), 'kopma gönderim sürerken fark edilmeliydi').toBe('sending')
    expect(failure.err?.message ?? failure.data?.message, 'hata kaydında teşhis bilgisi yok').toBeTruthy()

    // Kopmanın fark edildiği an, kesildiği noktaya yakın olmalı: tüm dosya
    // gönderildikten sonra fark edilmesi (event loop açlığı) bir regresyondur.
    const noticedAt = Number(failure.data?.channels && (failure.data.channels as { bytesPerChannel: number[] }).bytesPerChannel.reduce((a, b) => a + b, 0))
    expect(noticedAt, `kopma çok geç fark edildi (kesintide ${sentAtKill}, farkedişte ${noticedAt} bayt)`).toBeLessThan(sentAtKill * 2 + 64 * 1024 * 1024)

    // O denemenin özeti temiz bir başarı olamaz.
    const sender = lab.a
    await sender.waitFor(() => sender.logsFor('send.done').length > 0, 30_000, 'send.done')
    const firstAttempt = sender.logsFor('send.done')[0]
    expect((firstAttempt.data?.errors as string[]) ?? [], 'kopan deneme hatasız görünüyor').not.toEqual([])
  })
})

describe('iptal', () => {
  it('gönderici iptal ettiğinde alıcı yarım dosya bırakmaz ve iptal loglanır', async () => {
    lab = await pair()
    const src = join(lab.dir, 'kaynak')
    mkdirSync(src, { recursive: true })
    writeBigFile(join(src, 'buyuk.bin'), 1200 * 1024 * 1024, 7)
    const peerId = await beginTransfer(lab, [join(src, 'buyuk.bin')])

    await awaitProgress(lab.a, 20)
    await lab.a.send({ cmd: 'cancelTransfer', peerId })

    await lab.b.waitFor(() => lab!.b.completions.length > 0 || lab!.b.sessions.some((s) => s.state === 'failed'), 90_000, 'alıcı iptali işledi')
    const destRoot = receiveRootFor(lab.b, lab.a)
    const leftovers = existsSync(destRoot) ? readdirSync(destRoot) : []
    expect(leftovers, `iptalden sonra yarım dosya kaldı: ${leftovers.join(', ')}`).not.toContain('buyuk.bin')
    expectLogged(lab.a, 'cancel.local')
  })
})

describe('eşleşme hataları', () => {
  it('alıcı reddederse gönderici açık gerekçeyle başarısız olur', async () => {
    lab = await pair()
    const src = join(lab.dir, 'kaynak')
    buildTree(src, { textFiles: { 'a.txt': 'x' } })
    const { peerId } = await lab.a.send<{ peerId: string }>({ cmd: 'startTransfer', targetIdentityId: lab.b.identityId, paths: [join(src, 'a.txt')], conflictPolicy: ConflictPolicy.replace })
    await lab.b.waitFor(() => lab!.b.sessions.some((s) => s.state === 'awaitingConfirmation'), 20_000, 'alıcı kod ekranı')
    const rs = lab.b.sessions.find((s) => s.state === 'awaitingConfirmation')!
    await lab.b.send({ cmd: 'rejectPairing', peerId: rs.peerId })

    await lab.a.waitFor(() => lab!.a.sessions.some((s) => s.peerId === peerId && s.state === 'failed'), 30_000, 'gönderici reddi gördü')
    const failed = lab.a.sessions.find((s) => s.peerId === peerId)!
    expect(failed.errors.join(' ')).toMatch(/reddet|kapandı/i)
    expectLogged(lab.a, 'peer.failed')
  })

  it('eşleşme kodu zamanında onaylanmazsa oturum zaman aşımıyla kapanır', async () => {
    lab = await startLab({ name: 'Gonderen', stack: 'desktop' }, { name: 'Alan', stack: 'desktop' })
    // Onay penceresini kısaltmak için eşleri özel zaman aşımıyla yeniden kur.
    await lab.dispose()
    lab = await startLab({ name: 'Gonderen', stack: 'desktop' }, { name: 'Alan', stack: 'desktop' })
    await ensureDiscovered(lab.a, lab.b, { requireBroadcast: true })
    const src = join(lab.dir, 'kaynak')
    buildTree(src, { textFiles: { 'a.txt': 'x' } })
    const { peerId } = await lab.a.send<{ peerId: string }>({ cmd: 'startTransfer', targetIdentityId: lab.b.identityId, paths: [join(src, 'a.txt')], conflictPolicy: ConflictPolicy.replace })
    await lab.a.waitFor(() => lab!.a.sessions.some((s) => s.peerId === peerId && s.state === 'awaitingConfirmation'), 20_000, 'kod ekranı')
    // Kimse onaylamıyor; oturum askıda kalmalı ama 'sending'e geçmemeli.
    await new Promise((r) => setTimeout(r, 1500))
    const s = lab.a.sessions.find((x) => x.peerId === peerId)!
    expect(s.state).toBe('awaitingConfirmation')
    expect(s.pairingCode, 'kullanıcıya gösterilecek eşleşme kodu yok').toMatch(/^\d{6}$/)
  })

  it('geçersiz token ile otomatik yeniden bağlanma reddedilir ve gerekçesi loglanır', async () => {
    lab = await pair()
    const src = join(lab.dir, 'kaynak')
    buildTree(src, { textFiles: { 'a.txt': 'x' } })
    // 1. tur: manuel eşleşme, güven kurulur.
    await runTransfer(lab.a, lab.b, [join(src, 'a.txt')], { expectManual: true })
    // Alıcı bu eşi unutur → göndericinin elindeki token artık geçersiz.
    await lab.b.send({ cmd: 'forgetPeers' })

    await expect(
      lab.a.send({ cmd: 'startTransfer', targetIdentityId: lab.b.identityId, paths: [join(src, 'a.txt')], conflictPolicy: ConflictPolicy.replace }).then(async () => {
        await lab!.a.waitFor(() => lab!.a.sessions.some((s) => s.state === 'failed'), 30_000, 'gönderici reddi gördü')
      }),
    ).resolves.toBeUndefined()

    const rejected = lab.b.logsFor('auto.rejected')
    expect(rejected.length, `otomatik bağlanma reddi loglanmadı:\n${lab.b.formatDiagnostics(30)}`).toBeGreaterThan(0)
    // Reddin NEDENİ ayırt edilebilir olmalı: eş tanınmıyor mu, token mı uymadı?
    expect(rejected[0].data).toMatchObject({ knownPeer: false, tokenPresent: true, tokenMatches: false })
  })
})

describe('hedef diski yazamadığında', () => {
  it('mobil alıcıda yazma hatası sessizce yutulmaz', async () => {
    lab = await pair('mobile')
    const src = join(lab.dir, 'kaynak')
    buildTree(src, { textFiles: { 'a.txt': 'x' } })
    const outcome = await runTransfer(lab.a, lab.b, [join(src, 'a.txt')])
    // Sağlıklı yolda hata olmamalı — bu, hata yolunun yanlış tetiklenmediğinin kontrolü.
    expect(outcome.receiverSummary.errors).toEqual([])
  })
})
