// Kaldığı yerden devam (resume) için kalıcı oturum kayıtları.
//
// İki taraf da kendi görünümünü saklar:
//  - ReceiveSessionStore: hangi oturumda hangi dosyanın kaç baytı kesintisiz
//    yazıldı. Bu sayı yarım dosyanın <ad>.qspart uzantılı halinin güvenilir
//    uzunluğudur; yeniden bağlanınca gönderici tam bu offsetten devam eder.
//  - SendSessionStore: kopan bir gönderimin planını (kökler + politika)
//    saklar; otomatik yeniden bağlanma aynı oturumu sürdürür.
//
// Günlük her chunk'ta değil, en fazla sessionJournalIntervalMs'de bir yazılır:
// aksi halde 4 MB'lık her chunk için bir fsync 20 GB'lık aktarımı yavaşlatır.
// Süreç aniden ölürse günlük biraz geride kalır ve kaldığı yerden birkaç MB
// geriden devam edilir — doğruluk bozulmaz, yalnızca biraz iş tekrarlanır.

import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { TRANSFER_CONSTANTS, type ReceiveSessionRecord, type SendSessionRecord } from '../shared/types.js'
import { log } from '../shared/logger.js'

abstract class JsonStore<T extends { sessionId: string; updatedAtMs: number }> {
  protected records = new Map<string, T>()
  private readonly file: string
  private flushTimer: ReturnType<typeof setTimeout> | null = null
  protected readonly log = log('sessions')

  constructor(userDataDir: string, fileName: string) {
    mkdirSync(userDataDir, { recursive: true })
    this.file = join(userDataDir, fileName)
    if (existsSync(this.file)) {
      try {
        for (const record of JSON.parse(readFileSync(this.file, 'utf8')) as T[]) this.records.set(record.sessionId, record)
      } catch (err) {
        this.log.error('load.failed', err, { file: this.file })
      }
    }
    this.purgeExpired()
  }

  get(sessionId: string): T | undefined {
    return this.records.get(sessionId)
  }

  list(): T[] {
    return [...this.records.values()]
  }

  put(record: T): void {
    record.updatedAtMs = Date.now()
    this.records.set(record.sessionId, record)
    this.scheduleFlush()
  }

  remove(sessionId: string): void {
    if (this.records.delete(sessionId)) this.flush()
  }

  /** Gecikmeli yazım — sıcak yolda diske her seferinde inmemek için. */
  scheduleFlush(): void {
    if (this.flushTimer) return
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null
      this.flush()
    }, TRANSFER_CONSTANTS.sessionJournalIntervalMs)
    this.flushTimer.unref?.()
  }

  flush(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer)
      this.flushTimer = null
    }
    try {
      writeFileSync(this.file, JSON.stringify([...this.records.values()]))
    } catch (err) {
      this.log.error('flush.failed', err, { file: this.file })
    }
  }

  protected purgeExpired(): void {
    const cutoff = Date.now() - TRANSFER_CONSTANTS.sessionRetentionMs
    let changed = false
    for (const [id, record] of this.records) {
      if (record.updatedAtMs < cutoff) {
        this.onExpire(record)
        this.records.delete(id)
        changed = true
      }
    }
    if (changed) this.flush()
  }

  protected onExpire(_record: T): void {
    // alt sınıflar geçersiz kılar
  }
}

export class ReceiveSessionStore extends JsonStore<ReceiveSessionRecord> {
  constructor(userDataDir: string) {
    super(userDataDir, 'receive-sessions.json')
  }

  /** Süresi dolan oturumun yarım (.qspart) dosyalarını da siler. */
  protected override onExpire(record: ReceiveSessionRecord): void {
    for (const file of Object.values(record.files)) {
      if (file.done) continue
      try {
        rmSync(`${file.destPath}${TRANSFER_CONSTANTS.partSuffix}`, { force: true })
      } catch {
        // best effort
      }
    }
    this.log.info('expired', { sessionId: record.sessionId, files: Object.keys(record.files).length })
  }

  /** Oturumu ve ona ait tüm yarım dosyaları siler (iptal / tamamlanma). */
  discard(sessionId: string): void {
    const record = this.get(sessionId)
    if (!record) return
    for (const file of Object.values(record.files)) {
      if (file.done) continue
      try {
        rmSync(`${file.destPath}${TRANSFER_CONSTANTS.partSuffix}`, { force: true })
      } catch {
        // best effort
      }
    }
    this.remove(sessionId)
    this.log.info('discarded', { sessionId })
  }
}

export class SendSessionStore extends JsonStore<SendSessionRecord> {
  constructor(userDataDir: string) {
    super(userDataDir, 'send-sessions.json')
  }

  /** Bir eş için hâlâ tamamlanmamış oturumlar. */
  pendingFor(targetIdentityId: string): SendSessionRecord[] {
    return this.list().filter((r) => r.targetIdentityId === targetIdentityId && !r.done)
  }
}
