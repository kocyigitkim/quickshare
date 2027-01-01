// Mirrors ../../../electron/transfer.ts. Two differences forced by React
// Native's file APIs (no positional read/write like Node's fs):
//  - Sender reads each chunk by slicing it to a temp file and reading that
//    back as base64, which — combined with awaiting each channel write
//    before reading the next chunk — keeps the whole pipeline backpressure
//    safe (no unbounded native stream that can't be paused).
//  - Receiver can't write at an arbitrary byte offset, so it keeps a small
//    reorder buffer and only appends bytes once they're next-in-line;
//    chunks that arrive out of order (across the 4 parallel channels) wait
//    there briefly until the gap in front of them fills in.
// Every file is still SHA-256 checksummed — via the native fs.hash() call,
// so even multi-GB files verify fast without hashing in JS.

import { EventEmitter } from 'events'
import { v4 as uuidv4 } from 'uuid'
import RNFetchBlob from 'react-native-blob-util'
import { fromByteArray, toByteArray } from 'react-native-quick-base64'
import type Socket from 'react-native-tcp-socket/lib/types/Socket'
import { Buffer } from 'buffer'
import { ConflictPolicy, ItemKind, MessageType, TRANSFER_CONSTANTS, type SendPlan, type ResumeState, type TransferSummary } from '../shared/types'
import { log, humanBytes, describeError, type Logger } from '../shared/logger'
import { encodeFrame, encodeJsonFrame, encodeDataChunk, decodeDataChunk, FrameDecoder, type DataChunk, type Frame } from './protocol'
import { scanTree, sanitizeRelativePath, resolveDestination } from './fileSystem'
import type { DataChannelPool } from './dataChannels'

interface ManifestEntry {
  relativePath: string
  kind: ItemKind
  size: number
  mtimeMs: number
  mode: number
}

/** ../../../electron/transfer.ts'teki ReceiveJournal ile aynı sözleşme. */
export interface ReceiveJournal {
  begin(relativePath: string, size: number, destPath: string): void
  progress(relativePath: string, committed: number): void
  complete(relativePath: string): void
  flush(): void
  finish(): void
  cancel(): void
  readonly resumable: boolean
}

export const NO_JOURNAL: ReceiveJournal = {
  begin: () => {},
  progress: () => {},
  complete: () => {},
  flush: () => {},
  finish: () => {},
  cancel: () => {},
  resumable: false,
}

class SequentialFileWriter {
  private nextOffset = 0
  private readonly pending = new Map<number, Buffer>()
  private stream: { write(data: string): Promise<void>; close(): Promise<void> } | null = null
  /** Yeniden sıralama tamponunun tepe noktası — bellek baskısının teşhisi. */
  peakPending = 0
  peakPendingBytes = 0
  private pendingBytes = 0

  constructor(readonly destPath: string, readonly partPath: string, readonly size: number) {}

  get writtenBytes(): number {
    return this.nextOffset
  }

  get pendingCount(): number {
    return this.pending.size
  }

  /**
   * resumeFrom > 0 ise parça dosyası korunur ve tam o uzunluğa kırpılıp
   * sonuna eklenmeye devam edilir. RN'de truncate yok; kırpma slice+mv ile
   * yapılır (yalnızca günlük diskteki boyutla uyuşmadığında gerekir).
   */
  async open(resumeFrom = 0): Promise<void> {
    if (resumeFrom > 0) {
      const actual = Number((await RNFetchBlob.fs.stat(this.partPath)).size)
      if (actual > resumeFrom) {
        const tmp = `${this.partPath}.trim`
        await RNFetchBlob.fs.slice(this.partPath, tmp, 0, resumeFrom)
        await RNFetchBlob.fs.unlink(this.partPath).catch(() => {})
        await RNFetchBlob.fs.mv(tmp, this.partPath)
      }
      this.nextOffset = resumeFrom
    } else {
      await RNFetchBlob.fs.writeFile(this.partPath, '', 'utf8')
    }
    this.stream = await RNFetchBlob.fs.writeStream(this.partPath, 'base64', true)
  }

  /** Returns bytes newly flushed to disk (0 if this chunk had to wait for an earlier gap to fill). */
  async ingest(offset: number, bytes: Buffer): Promise<number> {
    if (offset < this.nextOffset) return 0 // yinelenen/geç kalmış chunk — zaten yazıldı
    if (offset !== this.nextOffset) {
      if (!this.pending.has(offset)) this.pendingBytes += bytes.length
      this.pending.set(offset, bytes)
      if (this.pending.size > this.peakPending) this.peakPending = this.pending.size
      if (this.pendingBytes > this.peakPendingBytes) this.peakPendingBytes = this.pendingBytes
      return 0
    }
    let flushed = 0
    await this.stream!.write(fromByteArray(bytes))
    this.nextOffset += bytes.length
    flushed += bytes.length
    while (this.pending.has(this.nextOffset)) {
      const next = this.pending.get(this.nextOffset)!
      this.pending.delete(this.nextOffset)
      this.pendingBytes -= next.length
      await this.stream!.write(fromByteArray(next))
      this.nextOffset += next.length
      flushed += next.length
    }
    return flushed
  }

  get complete(): boolean {
    return this.nextOffset >= this.size
  }

  async close(): Promise<void> {
    await this.stream?.close()
  }
}

export class TransferService extends EventEmitter {
  private bytesTransferred = 0
  private totalBytes = 0
  private filesTransferred = 0
  private totalFiles = 0
  private readonly skipped: string[] = []
  private readonly errors: string[] = []
  private startedAt = Date.now()
  private lastSampleBytes = 0
  private lastSampleAt = Date.now()
  private channels: DataChannelPool | null = null
  private currentPath: string | null = null
  private cancelled = false
  private log: Logger = log('transfer')
  private readonly counters = {
    chunksSent: 0,
    chunksReceived: 0,
    chunksReordered: 0,
    chunksBuffered: 0,
    filesSkipped: 0,
    checksumFailures: 0,
  }

  constructor(sid?: string) {
    super()
    if (sid) this.log = log('transfer', sid)
  }

  bindSid(sid: string): void {
    this.log = this.log.withSid(sid)
  }

  cancel(): void {
    this.log.warn('cancel.requested', { at: this.currentPath, bytes: this.bytesTransferred })
    this.cancelled = true
  }

  async send(control: Socket, channels: DataChannelPool, plan: SendPlan, resume?: ResumeState | null): Promise<TransferSummary> {
    this.channels = channels
    const resumeMap = new Map((resume?.files ?? []).map((f) => [f.relativePath, f]))
    this.startedAt = Date.now()
    const entries: { relativePath: string; kind: ItemKind; size: number; mtimeMs: number; mode: number; absolutePath: string }[] = []
    const scanDone = this.log.timer('send.scan', { roots: plan.roots.length })
    for (const root of plan.roots) {
      let items: Awaited<ReturnType<typeof scanTree>>
      try {
        items = await scanTree(root.absolutePath)
      } catch (err) {
        // Mobilde en sık: seçici (picker) URI'si süresi dolmuş ya da dosya
        // paylaşılan konteynerden silinmiş.
        this.log.error('send.scan.rootFailed', err, { root: root.absolutePath })
        throw err
      }
      for (const item of items) {
        const relativePath = item.relativePath.length > 0 ? `${root.namespacePrefix}/${item.relativePath}` : root.namespacePrefix
        const absolutePath = item.relativePath.length > 0 ? `${root.absolutePath}/${item.relativePath}` : root.absolutePath
        entries.push({ ...item, relativePath, absolutePath })
      }
    }

    this.totalFiles = entries.length
    this.totalBytes = entries.reduce((sum, e) => sum + e.size, 0)
    scanDone({ entries: entries.length, bytes: this.totalBytes })
    if (resumeMap.size > 0) {
      this.log.info('send.resume', {
        sessionId: resume?.sessionId,
        knownFiles: resumeMap.size,
        alreadyDone: [...resumeMap.values()].filter((f) => f.done).length,
        partialHuman: humanBytes([...resumeMap.values()].reduce((sum, f) => sum + (f.done ? 0 : f.committed), 0)),
      })
    }
    this.log.info('send.begin', {
      files: this.totalFiles,
      totalBytes: this.totalBytes,
      totalHuman: humanBytes(this.totalBytes),
      largestFile: humanBytes(entries.reduce((m, e) => (e.size > m ? e.size : m), 0)),
      chunkSize: humanBytes(TRANSFER_CONSTANTS.chunkSize),
      conflictPolicy: plan.conflictPolicy,
    })
    control.write(encodeJsonFrame(MessageType.manifest, entries.map(({ absolutePath: _drop, ...rest }) => rest)))
    this.log.debug('send.manifest.sent', { entries: entries.length })

    const progressTimer = setInterval(() => this.emitProgress(this.currentPath), 500)
    // Multiple entries stream concurrently, sharing the 4-channel pool via its
    // own round-robin — this is what actually keeps all 4 TCP channels busy
    // (previously one file finished, including its checksum/fileEnd round
    // trip, before the next one started, leaving channels idle in between).
    // The receiver already supports this: writers is a Map keyed by path, so
    // concurrent fileBegin/dataChunk/fileEnd streams for different files
    // interleave safely.
    const CONCURRENCY = TRANSFER_CONSTANTS.dataChannelCount
    let nextIndex = 0
    let aborted = false

    const runEntry = async (entry: (typeof entries)[number]): Promise<void> => {
      this.currentPath = entry.relativePath

      if (resumeMap.get(entry.relativePath)?.done) {
        this.bytesTransferred += entry.size
        this.filesTransferred += 1
        this.log.info('send.file.alreadyDone', { path: entry.relativePath, size: entry.size })
        this.emitProgress(entry.relativePath)
        return
      }

      if (entry.size <= TRANSFER_CONSTANTS.smallFileBatchThreshold) {
        this.log.trace('send.file.small', { path: entry.relativePath, size: entry.size })
        const data = await RNFetchBlob.fs.readFile(entry.absolutePath, 'base64')
        const checksum = await RNFetchBlob.fs.hash(entry.absolutePath, 'sha256')
        control.write(encodeJsonFrame(MessageType.fileBatch, { relativePath: entry.relativePath, data, checksum }))
        this.bytesTransferred += entry.size
        this.filesTransferred += 1
        this.emitProgress(entry.relativePath)
      } else {
        const fileStart = Date.now()
        const totalChunks = Math.ceil(entry.size / TRANSFER_CONSTANTS.chunkSize)
        const hashDone = this.log.timer('send.file.hash', { path: entry.relativePath, size: entry.size })
        let checksum: string
        try {
          checksum = await RNFetchBlob.fs.hash(entry.absolutePath, 'sha256')
          hashDone({})
        } catch (err) {
          hashDone({}, err)
          throw err
        }
        const resumeFrom = Math.min(Math.max(resumeMap.get(entry.relativePath)?.committed ?? 0, 0), entry.size)
        this.log.info('send.file.begin', {
          path: entry.relativePath,
          size: entry.size,
          human: humanBytes(entry.size),
          chunks: totalChunks,
          resumeFrom,
        })
        control.write(encodeJsonFrame(MessageType.fileBegin, { relativePath: entry.relativePath, size: entry.size, resumeFrom }))
        let offset = resumeFrom
        let chunkIndex = 0
        if (resumeFrom > 0) this.bytesTransferred += resumeFrom
        while (offset < entry.size && !this.cancelled && !aborted) {
          const length = Math.min(TRANSFER_CONSTANTS.chunkSize, entry.size - offset)
          let bytes: Buffer
          try {
            bytes = await readFileChunk(entry.absolutePath, offset, offset + length)
          } catch (err) {
            // Geçici chunk dosyası yazılamadı (cache dolu) veya kaynak
            // dosya kayboldu — GB'lık aktarımda en sık mobil hata.
            this.log.error('send.file.readFailed', err, { path: entry.relativePath, offset, length, chunk: chunkIndex })
            throw err
          }
          if (bytes.length === 0) throw new Error(`Dosya beklenenden kısa: ${entry.relativePath} (${offset}/${entry.size})`)
          await channels.write(encodeDataChunk(entry.relativePath, offset, bytes))
          offset += bytes.length
          this.bytesTransferred += bytes.length
          chunkIndex += 1
          this.counters.chunksSent += 1
          if (chunkIndex === 1 || chunkIndex === totalChunks || chunkIndex % Math.max(1, Math.floor(totalChunks / 10)) === 0) {
            const elapsed = (Date.now() - fileStart) / 1000
            this.log.debug('send.file.progress', {
              path: entry.relativePath,
              chunk: chunkIndex,
              of: totalChunks,
              offset,
              pct: Math.round((offset / entry.size) * 100),
              mbps: elapsed > 0 ? Math.round((offset / 1024 / 1024 / elapsed) * 10) / 10 : 0,
            })
          }
        }
        if (this.cancelled || aborted) {
          this.log.warn('send.file.aborted', { path: entry.relativePath, offset, size: entry.size, cancelled: this.cancelled })
          return
        }
        control.write(encodeJsonFrame(MessageType.fileEnd, { relativePath: entry.relativePath, checksum }))
        this.filesTransferred += 1
        const ms = Date.now() - fileStart
        this.log.info('send.file.end', {
          path: entry.relativePath,
          size: entry.size,
          ms,
          mbps: ms > 0 ? Math.round((entry.size / 1024 / 1024 / (ms / 1000)) * 10) / 10 : 0,
          checksum: checksum.slice(0, 16),
        })
        this.emitProgress(entry.relativePath)
      }
    }

    try {
      const workers = Array.from({ length: Math.min(CONCURRENCY, entries.length) }, async () => {
        while (nextIndex < entries.length && !this.cancelled && !aborted) {
          const entry = entries[nextIndex++]
          try {
            await runEntry(entry)
          } catch (err) {
            aborted = true
            this.log.error('send.entry.failed', err, { path: entry.relativePath, size: entry.size })
            throw err
          }
        }
      })
      await Promise.all(workers)
      if (this.cancelled) this.errors.push('İptal edildi')
      else control.write(encodeFrame(MessageType.complete, Buffer.alloc(0)))
    } catch (err) {
      this.errors.push(String(err))
      this.log.error('send.failed', err, {
        sentFiles: this.filesTransferred,
        totalFiles: this.totalFiles,
        bytes: this.bytesTransferred,
        totalBytes: this.totalBytes,
        at: this.currentPath,
        counters: { ...this.counters },
        channels: channels.stats(),
      })
      control.write(encodeJsonFrame(MessageType.error, { message: String(err) }))
      throw err
    } finally {
      clearInterval(progressTimer)
    }

    this.emitProgress(this.currentPath)
    const sendSummary = this.summary()
    this.log.info('send.done', {
      ...sendSummary,
      human: humanBytes(sendSummary.bytesTransferred),
      mbps: sendSummary.durationMs > 0 ? Math.round((sendSummary.bytesTransferred / 1024 / 1024 / (sendSummary.durationMs / 1000)) * 10) / 10 : 0,
      counters: { ...this.counters },
      channels: channels.stats(),
    })
    return sendSummary
  }

  async receive(
    control: Socket,
    channels: DataChannelPool,
    receiveRoot: string,
    conflictPolicy: ConflictPolicy,
    journal: ReceiveJournal = NO_JOURNAL,
  ): Promise<TransferSummary> {
    this.channels = channels
    this.startedAt = Date.now()
    const writers = new Map<string, SequentialFileWriter>()
    const finishedAwaitingChecksum = new Map<string, { partPath: string; destPath: string }>() // relativePath -> yollar
    const pendingChecksum = new Map<string, string>() // relativePath -> checksum
    const earlyChunks = new Map<string, DataChunk[]>() // chunks that raced ahead of their fileBegin (channels are separate sockets)
    const progressTimer = setInterval(() => this.emitProgress(this.currentPath), 500)
    this.log.info('receive.begin', { receiveRoot, conflictPolicy, resumable: journal.resumable })

    return new Promise<TransferSummary>((resolvePromise, reject) => {
      let receivedComplete = false
      let finished = false
      let verifying = 0
      let lastFrameAt = Date.now()
      // control frames must apply in arrival order (manifest → directory →
      // fileBegin → fileEnd); their handlers await, so without this chain
      // consecutive handlers would interleave. dataChunk stays concurrent.
      let controlQueue: Promise<void> = Promise.resolve()

      const finish = () => {
        if (finished) return
        finished = true
        clearInterval(progressTimer)
        clearInterval(watchdog)
        if (receivedComplete && this.filesTransferred + this.skipped.length >= this.totalFiles) journal.finish()
        if (receivedComplete && this.filesTransferred + this.skipped.length < this.totalFiles) {
          const msg = `Eksik dosya: ${this.totalFiles} bekleniyordu, ${this.filesTransferred} alındı`
          this.errors.push(msg)
          this.log.error('receive.incomplete', new Error(msg), {
            resumable: journal.resumable,
            expectedFiles: this.totalFiles,
            gotFiles: this.filesTransferred,
            skipped: this.skipped.length,
            stillOpen: [...writers.entries()].map(([path, w]) => ({ path, written: w.writtenBytes, size: w.size, pending: w.pendingCount })),
            awaitingChecksum: [...finishedAwaitingChecksum.keys()],
            pendingChecksum: [...pendingChecksum.keys()],
            orphanChunkPaths: [...earlyChunks.keys()],
            bytes: this.bytesTransferred,
            totalBytes: this.totalBytes,
          })
        }
        this.emitProgress(this.currentPath)
        const doneSummary = this.summary()
        this.log.info('receive.done', {
          ...doneSummary,
          human: humanBytes(doneSummary.bytesTransferred),
          mbps: doneSummary.durationMs > 0 ? Math.round((doneSummary.bytesTransferred / 1024 / 1024 / (doneSummary.durationMs / 1000)) * 10) / 10 : 0,
          receivedComplete,
          counters: { ...this.counters },
          channels: channels.stats(),
        })
        resolvePromise(doneSummary)
      }
      const maybeFinish = () => {
        if (receivedComplete && verifying === 0 && writers.size === 0 && pendingChecksum.size === 0 && finishedAwaitingChecksum.size === 0) finish()
      }
      const verifyAndFinalize = async (relativePath: string, partPath: string, destPath: string, expectedChecksum: string) => {
        verifying += 1
        const t0 = Date.now()
        try {
          const actual = await RNFetchBlob.fs.hash(partPath, 'sha256')
          if (actual === expectedChecksum) {
            // Ancak doğrulandıktan sonra nihai adına taşınır.
            await RNFetchBlob.fs.unlink(destPath).catch(() => {})
            await RNFetchBlob.fs.mv(partPath, destPath)
            journal.complete(relativePath)
            this.filesTransferred += 1
            this.log.info('receive.file.verified', { path: relativePath, ms: Date.now() - t0, checksum: expectedChecksum.slice(0, 16) })
          } else {
            this.counters.checksumFailures += 1
            this.errors.push(`Checksum uyuşmuyor: ${relativePath}`)
            let sizeOnDisk: number | null = null
            try {
              sizeOnDisk = Number((await RNFetchBlob.fs.stat(partPath)).size)
            } catch {
              // best effort
            }
            this.log.error('receive.file.checksumMismatch', new Error('checksum mismatch'), {
              path: relativePath,
              dest: destPath,
              part: partPath,
              expected: expectedChecksum,
              actual,
              sizeOnDisk,
            })
            // Bozuk parça saklanmaz: devam yerine baştan alınmalı.
            await RNFetchBlob.fs.unlink(partPath).catch(() => {})
            journal.progress(relativePath, 0)
          }
          this.emitProgress(relativePath)
        } catch (err) {
          this.errors.push(String(err))
          this.log.error('receive.file.verifyFailed', err, { path: relativePath, dest: destPath })
        } finally {
          verifying -= 1
          maybeFinish()
        }
      }

      /**
       * Yarım dosyaları kapatır. Oturum sürdürülebilirse .qspart dosyaları
       * ve günlük korunur; nihai hedef adında hiçbir zaman doğrulanmamış
       * dosya bulunmadığı için güvence bozulmaz.
       */
      const closeWriters = async (deletePartials: boolean) => {
        if (writers.size > 0) {
          const files = [...writers.entries()].map(([path, w]) => ({ path, written: w.writtenBytes, size: w.size }))
          if (deletePartials) this.log.warn('receive.discardPartials', { files })
          else this.log.warn('receive.keepPartials', { files, reason: 'oturum sürdürülebilir' })
        }
        for (const [relativePath, writer] of writers) {
          await writer.close().catch(() => {})
          journal.progress(relativePath, writer.writtenBytes)
          if (deletePartials) await RNFetchBlob.fs.unlink(writer.partPath).catch(() => {})
        }
        writers.clear()
        earlyChunks.clear()
        journal.flush()
      }
      const discardPartials = async () => closeWriters(!journal.resumable)

      const ingestChunk = async (chunk: DataChunk) => {
        if (this.cancelled) return
        const writer = writers.get(chunk.relativePath)
        if (!writer) {
          if (this.skipped.includes(chunk.relativePath)) return
          const queued = earlyChunks.get(chunk.relativePath) ?? []
          queued.push(chunk)
          earlyChunks.set(chunk.relativePath, queued)
          this.counters.chunksBuffered += 1
          if (queued.length === 1 || queued.length % 16 === 0) {
            this.log.warn('receive.chunk.orphanBuffered', { path: chunk.relativePath, depth: queued.length, offset: chunk.offset })
          }
          if (queued.length > 64) {
            earlyChunks.delete(chunk.relativePath)
            this.errors.push(`Beklenmeyen veri: ${chunk.relativePath}`)
            // fileBegin hiç gelmedi: kontrol soketi ile veri kanalları
            // arasındaki sıra bozulmuş demektir — kritik teşhis noktası.
            this.log.error('receive.chunk.orphanOverflow', new Error('64 chunk buffered without fileBegin'), {
              path: chunk.relativePath,
              firstOffset: queued[0]?.offset,
              lastOffset: chunk.offset,
            })
          }
          return
        }
        this.counters.chunksReceived += 1
        let flushed: number
        try {
          flushed = await writer.ingest(chunk.offset, chunk.bytes)
        } catch (err) {
          // Depolama dolu / yazma izni yok: mobilde GB'lık aktarımın
          // en sık kırıldığı yer.
          this.log.error('receive.write.failed', err, {
            path: chunk.relativePath,
            dest: writer.destPath,
            offset: chunk.offset,
            bytes: chunk.bytes.length,
            written: writer.writtenBytes,
            size: writer.size,
          })
          throw err
        }
        if (flushed === 0) this.counters.chunksReordered += 1
        else journal.progress(chunk.relativePath, writer.writtenBytes)
        this.bytesTransferred += flushed
        if (writer.complete) {
          await writer.close()
          this.log.info('receive.file.written', {
            path: chunk.relativePath,
            size: writer.size,
            human: humanBytes(writer.size),
            peakReorderBuffer: writer.peakPending,
            peakReorderBytes: humanBytes(writer.peakPendingBytes),
          })
          writers.delete(chunk.relativePath)
          const checksum = pendingChecksum.get(chunk.relativePath)
          if (checksum) {
            pendingChecksum.delete(chunk.relativePath)
            void verifyAndFinalize(chunk.relativePath, writer.partPath, writer.destPath, checksum)
          } else {
            finishedAwaitingChecksum.set(chunk.relativePath, { partPath: writer.partPath, destPath: writer.destPath })
          }
        }
      }

      const handleControl = async (frame: Frame) => {
        try {
          const json = frame.payload.length > 0 ? JSON.parse(frame.payload.toString('utf8')) : null

          switch (frame.type) {
            case MessageType.manifest: {
              const entries = json as ManifestEntry[]
              this.totalFiles = entries.filter((e) => e.kind === ItemKind.file).length
              this.totalBytes = entries.reduce((sum, e) => sum + (e.kind === ItemKind.file ? e.size : 0), 0)
              this.log.info('receive.manifest', {
                entries: entries.length,
                files: this.totalFiles,
                totalBytes: this.totalBytes,
                human: humanBytes(this.totalBytes),
                largest: humanBytes(entries.reduce((m, e) => (e.size > m ? e.size : m), 0)),
              })
              break
            }
            case MessageType.directory: {
              const dest = resolveOrSkip(json.relativePath, receiveRoot, this.skipped)
              if (dest && !(await RNFetchBlob.fs.exists(dest))) await RNFetchBlob.fs.mkdir(dest)
              break
            }
            case MessageType.symlink: {
              this.log.warn('receive.symlink.skipped', { path: json.relativePath, linkTarget: json.linkTarget ?? null })
              this.skipped.push(json.relativePath) // symlinks aren't representable in app-sandbox storage
              break
            }
            case MessageType.fileBatch: {
              const dest = resolveOrSkip(json.relativePath, receiveRoot, this.skipped)
              if (dest && !(await shouldSkipExisting(dest, conflictPolicy, this.skipped, json.relativePath))) {
                this.currentPath = json.relativePath
                await RNFetchBlob.fs.writeFile(dest, json.data, 'base64')
                const actual = await RNFetchBlob.fs.hash(dest, 'sha256')
                if (actual === json.checksum) {
                  this.bytesTransferred += Buffer.byteLength(json.data, 'base64')
                  this.filesTransferred += 1
                } else {
                  this.counters.checksumFailures += 1
                  this.errors.push(`Checksum uyuşmuyor: ${json.relativePath}`)
                  this.log.error('receive.batch.checksumMismatch', new Error('checksum mismatch'), {
                    path: json.relativePath,
                    expected: json.checksum,
                    actual,
                  })
                  await RNFetchBlob.fs.unlink(dest).catch(() => {})
                }
                this.emitProgress(json.relativePath)
              }
              break
            }
            case MessageType.fileBegin: {
              const dest = resolveOrSkip(json.relativePath, receiveRoot, this.skipped)
              if (dest && !(await shouldSkipExisting(dest, conflictPolicy, this.skipped, json.relativePath))) {
                this.currentPath = json.relativePath
                const partPath = `${dest}${TRANSFER_CONSTANTS.partSuffix}`
                const requestedResume = typeof json.resumeFrom === 'number' ? json.resumeFrom : 0
                // Devam noktası ancak parça dosyası o kadar bayt taşıyorsa kabul edilir.
                let onDisk = 0
                if (requestedResume > 0 && (await RNFetchBlob.fs.exists(partPath))) {
                  onDisk = Number((await RNFetchBlob.fs.stat(partPath)).size)
                }
                const resumeFrom = Math.min(requestedResume, onDisk)
                const writer = new SequentialFileWriter(dest, partPath, json.size)
                try {
                  await writer.open(resumeFrom)
                } catch (err) {
                  this.log.error('receive.file.openFailed', err, { path: json.relativePath, dest, part: partPath, size: json.size })
                  throw err
                }
                writers.set(json.relativePath, writer)
                journal.begin(json.relativePath, json.size, dest)
                journal.progress(json.relativePath, resumeFrom)
                this.log.info('receive.file.begin', {
                  path: json.relativePath,
                  size: json.size,
                  human: humanBytes(json.size),
                  dest,
                  resumeFrom,
                  requestedResume,
                  partOnDisk: onDisk,
                })
                if (requestedResume > resumeFrom) {
                  this.log.warn('receive.resume.rejected', { path: json.relativePath, requestedResume, partOnDisk: onDisk, reason: 'parça dosyası beklenenden kısa' })
                }
                this.emitProgress(json.relativePath)
                const early = earlyChunks.get(json.relativePath)
                if (early) {
                  earlyChunks.delete(json.relativePath)
                  this.log.debug('receive.file.replayOrphans', { path: json.relativePath, chunks: early.length })
                  // offset sırasına koy: SequentialFileWriter sıralı bekler
                  early.sort((a, b) => a.offset - b.offset)
                  for (const c of early) await ingestChunk(c)
                }
              } else {
                this.counters.filesSkipped += 1
                this.log.warn('receive.file.declined', {
                  path: json.relativePath,
                  reason: dest ? 'conflict-skip' : 'path-rejected',
                  droppedChunks: earlyChunks.get(json.relativePath)?.length ?? 0,
                })
                earlyChunks.delete(json.relativePath) // deliberately skipped — drop, don't buffer
              }
              break
            }
            case MessageType.fileEnd: {
              const paths = finishedAwaitingChecksum.get(json.relativePath)
              if (paths) {
                finishedAwaitingChecksum.delete(json.relativePath)
                // not awaited: hashing a big file must not stall later control frames
                void verifyAndFinalize(json.relativePath, paths.partPath, paths.destPath, json.checksum)
              } else if (writers.has(json.relativePath)) {
                pendingChecksum.set(json.relativePath, json.checksum)
              }
              break
            }
            case MessageType.error: {
              this.errors.push(json.message)
              this.log.error('receive.peerReportedError', new Error(String(json.message)), { at: this.currentPath })
              break
            }
            case MessageType.complete: {
              receivedComplete = true
              this.log.debug('receive.complete.frame', {
                files: this.filesTransferred,
                totalFiles: this.totalFiles,
                stillOpen: writers.size,
                verifying,
                awaitingChecksum: finishedAwaitingChecksum.size,
              })
              maybeFinish()
              break
            }
            case MessageType.cancel: {
              this.cancelled = true
              this.log.warn('receive.cancelled.byPeer', { at: this.currentPath, bytes: this.bytesTransferred })
              this.errors.push('İptal edildi')
              // Kullanıcı iptali sürdürülebilir bir kesinti değildir.
              await closeWriters(true)
              journal.cancel()
              finish()
              break
            }
          }
        } catch (err) {
          this.errors.push(String(err))
          this.log.error('receive.frame.failed', err, {
            frameType: MessageType[frame.type] ?? frame.type,
            payloadBytes: frame.payload.length,
            at: this.currentPath,
          })
        }
      }

      // returns the processing promise so DataChannelPool/control flow-control can
      // await it (pause the socket until the bytes actually hit disk)
      const handleFrame = (frame: Frame): Promise<void> => {
        lastFrameAt = Date.now()
        if (frame.type === MessageType.dataChunk) {
          try {
            return ingestChunk(decodeDataChunk(frame.payload)).catch((err) => {
              this.errors.push(String(err))
            })
          } catch (err) {
            this.errors.push(String(err))
            return Promise.resolve()
          }
        }
        controlQueue = controlQueue.then(() => handleControl(frame))
        return controlQueue
      }

      // liveness: data channels are separate sockets, so a dead sender can leave
      // the control socket open — if nothing arrived for 30s, give up cleanly
      const watchdog = setInterval(() => {
        if (receivedComplete || Date.now() - lastFrameAt < 30_000) return
        this.errors.push('Bağlantı zaman aşımına uğradı (veri akışı durdu)')
        this.log.error('receive.stalled', new Error('no frames for 30000ms'), {
          silentMs: Date.now() - lastFrameAt,
          bytes: this.bytesTransferred,
          totalBytes: this.totalBytes,
          at: this.currentPath,
          stillOpen: [...writers.entries()].map(([path, w]) => ({ path, written: w.writtenBytes, size: w.size })),
          channels: channels.stats(),
          lastChannelError: channels.lastError() ? describeError(channels.lastError()) : null,
        })
        void discardPartials().then(finish)
      }, 30_000)

      const controlDecoder = new FrameDecoder()
      control.on('data', (chunk) => {
        const frames: Frame[] = []
        controlDecoder.push(toBuffer(chunk), (f) => frames.push(f))
        if (frames.length === 0) return
        // same flow control as the data channels: a burst of fileBatch frames
        // (thousands of small files) must not outrun the disk writes
        control.pause()
        void (async () => {
          for (const frame of frames) await handleFrame(frame)
        })()
          .catch(() => {})
          .then(() => control.resume())
      })
      control.on('error', (err) => {
        this.log.error('receive.control.error', err, {
          bytes: this.bytesTransferred,
          totalBytes: this.totalBytes,
          stillOpen: [...writers.keys()],
          channels: channels.stats(),
        })
        clearInterval(progressTimer)
        clearInterval(watchdog)
        void discardPartials() // truncated files must not be left looking delivered
        reject(err)
      })
      control.on('close', () => {
        // only local hashing left — let maybeFinish resolve normally
        if (receivedComplete && writers.size === 0 && finishedAwaitingChecksum.size === 0) return
        this.log.error('receive.control.closedEarly', new Error('control socket closed before completion'), {
          receivedComplete,
          bytes: this.bytesTransferred,
          totalBytes: this.totalBytes,
          files: this.filesTransferred,
          totalFiles: this.totalFiles,
          stillOpen: [...writers.keys()],
          channels: channels.stats(),
        })
        clearInterval(progressTimer) // no-op if already finished; otherwise the timers must not outlive the socket
        clearInterval(watchdog)
        void discardPartials()
        reject(new Error('Bağlantı kapandı'))
      })
      channels.setFrameHandler(handleFrame)
    })
  }

  private emitProgress(currentPath: string | null): void {
    const now = Date.now()
    const elapsed = (now - this.lastSampleAt) / 1000
    const bytesPerSecond = elapsed > 0 ? (this.bytesTransferred - this.lastSampleBytes) / elapsed : 0
    this.lastSampleAt = now
    this.lastSampleBytes = this.bytesTransferred
    this.emit('progress', {
      bytesTransferred: this.bytesTransferred,
      totalBytes: this.totalBytes,
      filesTransferred: this.filesTransferred,
      totalFiles: this.totalFiles,
      currentPath,
      bytesPerSecond,
      channelBytes: this.channels ? [...this.channels.channelBytes] : [],
    })
  }

  private summary(): TransferSummary {
    return {
      filesTransferred: this.filesTransferred,
      bytesTransferred: this.bytesTransferred,
      durationMs: Date.now() - this.startedAt,
      skipped: this.skipped,
      errors: this.errors,
    }
  }
}

async function readFileChunk(path: string, start: number, end: number): Promise<Buffer> {
  const tmpPath = `${RNFetchBlob.fs.dirs.CacheDir}/qs-chunk-${uuidv4()}`
  try {
    await RNFetchBlob.fs.slice(path, tmpPath, start, end)
  } catch (err) {
    throw new Error(`chunk okunamadı (${start}-${end}) ${path}`, { cause: err })
  }
  const base64 = await RNFetchBlob.fs.readFile(tmpPath, 'base64')
  RNFetchBlob.fs.unlink(tmpPath).catch(() => {})
  const u = toByteArray(base64)
  return Buffer.from(u.buffer as ArrayBuffer, u.byteOffset, u.byteLength)
}

function toBuffer(chunk: unknown): Buffer {
  return typeof chunk === 'string' ? Buffer.from(chunk, 'base64') : Buffer.from(chunk as Uint8Array)
}

function resolveOrSkip(relativePath: string, receiveRoot: string, skipped: string[]): string | null {
  const sanitized = sanitizeRelativePath(relativePath)
  const dest = sanitized ? resolveDestination(receiveRoot, sanitized) : null
  if (!dest) skipped.push(relativePath)
  return dest
}

async function shouldSkipExisting(dest: string, policy: ConflictPolicy, skipped: string[], relativePath: string): Promise<boolean> {
  if (policy === ConflictPolicy.skip && (await RNFetchBlob.fs.exists(dest))) {
    skipped.push(relativePath)
    return true
  }
  return false
}
