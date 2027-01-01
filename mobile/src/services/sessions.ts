// ../../../electron/sessions.ts'in mobil aynası: AsyncStorage üzerinde
// kalıcı oturum kayıtları. Amaç aynı — kopan bir aktarımın yeniden
// bağlanınca kaldığı yerden sürmesi.

import AsyncStorage from '@react-native-async-storage/async-storage'
import RNFetchBlob from 'react-native-blob-util'
import { TRANSFER_CONSTANTS, type ReceiveSessionRecord, type SendSessionRecord } from '../shared/types'
import { log } from '../shared/logger'

abstract class JsonStore<T extends { sessionId: string; updatedAtMs: number }> {
  protected records = new Map<string, T>()
  private flushTimer: ReturnType<typeof setTimeout> | null = null
  private writing = false
  protected readonly log = log('sessions')

  constructor(private readonly key: string) {}

  async load(): Promise<void> {
    try {
      const raw = await AsyncStorage.getItem(this.key)
      if (raw) for (const record of JSON.parse(raw) as T[]) this.records.set(record.sessionId, record)
    } catch (err) {
      this.log.error('load.failed', err, { key: this.key })
    }
    await this.purgeExpired()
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
    if (this.records.delete(sessionId)) void this.flush()
  }

  scheduleFlush(): void {
    if (this.flushTimer) return
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null
      void this.flush()
    }, TRANSFER_CONSTANTS.sessionJournalIntervalMs)
  }

  async flush(): Promise<void> {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer)
      this.flushTimer = null
    }
    if (this.writing) return
    this.writing = true
    try {
      await AsyncStorage.setItem(this.key, JSON.stringify([...this.records.values()]))
    } catch (err) {
      this.log.error('flush.failed', err, { key: this.key })
    } finally {
      this.writing = false
    }
  }

  protected async purgeExpired(): Promise<void> {
    const cutoff = Date.now() - TRANSFER_CONSTANTS.sessionRetentionMs
    let changed = false
    for (const [id, record] of this.records) {
      if (record.updatedAtMs < cutoff) {
        await this.onExpire(record)
        this.records.delete(id)
        changed = true
      }
    }
    if (changed) await this.flush()
  }

  protected async onExpire(_record: T): Promise<void> {
    // alt sınıflar geçersiz kılar
  }
}

async function removePart(destPath: string): Promise<void> {
  await RNFetchBlob.fs.unlink(`${destPath}${TRANSFER_CONSTANTS.partSuffix}`).catch(() => {})
}

export class ReceiveSessionStore extends JsonStore<ReceiveSessionRecord> {
  constructor() {
    super('quickshare.receiveSessions')
  }

  protected override async onExpire(record: ReceiveSessionRecord): Promise<void> {
    for (const file of Object.values(record.files)) if (!file.done) await removePart(file.destPath)
    this.log.info('expired', { sessionId: record.sessionId })
  }

  async discard(sessionId: string): Promise<void> {
    const record = this.get(sessionId)
    if (!record) return
    for (const file of Object.values(record.files)) if (!file.done) await removePart(file.destPath)
    this.remove(sessionId)
    this.log.info('discarded', { sessionId })
  }
}

export class SendSessionStore extends JsonStore<SendSessionRecord> {
  constructor() {
    super('quickshare.sendSessions')
  }

  pendingFor(targetIdentityId: string): SendSessionRecord[] {
    return this.list().filter((r) => r.targetIdentityId === targetIdentityId && !r.done)
  }
}
