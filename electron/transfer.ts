// Mirrors Swift Services/TransferService.swift.
// Walks a set of root folders into a manifest, streams it over the control
// socket, and streams file bytes over the 4-way DataChannelPool.
//
// Every file is SHA-256 checksummed. Small files are hashed in memory
// before/after the single write. Large (chunked) files can't be hashed
// incrementally on the receiver — chunks arrive out of order across the 4
// parallel channels — so once a file is fully written AND its checksum
// (sent in fileEnd) has arrived, the receiver re-reads it sequentially
// from disk and hashes it. A file only counts as transferred once its
// checksum matches; a mismatch is reported as an error instead.

import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import { mkdirSync, symlinkSync, existsSync, openSync, writeSync, readSync, closeSync, unlinkSync, chmodSync, realpathSync, statSync, renameSync, ftruncateSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'
import type { Socket } from 'node:net'
import {
  ConflictPolicy,
  ItemKind,
  MessageType,
  TRANSFER_CONSTANTS,
  type SendPlan,
  type ResumeState,
  type TransferSummary,
} from '../shared/types.js'
import { log, humanBytes, describeError, type Logger } from '../shared/logger.js'
import { encodeFrame, encodeJsonFrame, encodeDataChunk, decodeDataChunk, FrameDecoder, type Frame, type DataChunk } from './protocol.js'
import { scanTree } from './filesystem.js'
import { sanitizeRelativePath, resolveDestination, isWithinRoot } from './pathSanitizer.js'
import type { DataChannelPool } from './dataChannels.js'
import type { AppsDestMap } from './apps.js'

interface ManifestEntry {
  relativePath: string
  kind: ItemKind
  size: number
  mtimeMs: number
  mode: number
  linkTarget?: string
}

interface OpenFile {
  fd: number
  /** Nihai hedef; dosya ancak checksum doğrulanınca buraya taşınır. */
  destPath: string
  /** Yazımın sürdüğü geçici ad (<destPath>.qspart). */
  partPath: string
  size: number
  written: number
  /** 0'dan itibaren kesintisiz yazılmış bayt sayısı — devam noktası budur. */
  committed: number
  /** Henüz kesintisiz öneke eklenememiş chunk'lar: offset -> uzunluk. */
  gaps: Map<number, number>
}

/**
 * Alıcının kalıcı ilerleme günlüğü. TransferService dosya sistemine değil
 * bu arayüze yazar; PairingManager onu ReceiveSessionStore'a bağlar.
 * Oturum yoksa (devam desteklenmiyorsa) NO_JOURNAL kullanılır.
 */
export interface ReceiveJournal {
  begin(relativePath: string, size: number, destPath: string): void
  progress(relativePath: string, committed: number): void
  complete(relativePath: string): void
  /** Bekleyen günlük yazımını hemen diske indirir. */
  flush(): void
  /** Oturum bitti; yarım dosya kalmadı. */
  finish(): void
  /** İptal/temizlik: yarım dosyalar ve kayıt silinsin. */
  cancel(): void
  /** Bu oturum kaldığı yerden sürdürülebilir mi (yarım dosyalar korunsun mu). */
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

/**
 * Drives one send or one receive over an already-paired control socket +
 * data channel pool. Emits 'progress' (TransferProgress-shaped) and
 * resolves with a TransferSummary when the session completes.
 */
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
  /** Hata anında "en son ne yapıyorduk" dökümü için canlı sayaçlar. */
  private readonly counters = {
    chunksSent: 0,
    chunksReceived: 0,
    chunksBuffered: 0,
    filesSkipped: 0,
    checksumFailures: 0,
  }

  constructor(sid?: string) {
    super()
    if (sid) this.log = log('transfer', sid)
  }

  /** Eşleşme tamamlandıktan sonra korelasyon kimliğini bağlar. */
  bindSid(sid: string): void {
    this.log = this.log.withSid(sid)
  }

  /** Sender-side cancel: the send loop checks this between entries and between chunks. */
  cancel(): void {
    this.log.warn('cancel.requested', { at: this.currentPath, bytes: this.bytesTransferred })
    this.cancelled = true
  }

  async send(control: Socket, channels: DataChannelPool, plan: SendPlan, resume?: ResumeState | null): Promise<TransferSummary> {
    this.channels = channels
    // Alıcının bildirdiği devam noktaları: yol -> {committed, done}
    const resumeMap = new Map((resume?.files ?? []).map((f) => [f.relativePath, f]))
    this.startedAt = Date.now() // measure the transfer itself, not the pairing/confirmation wait
    this.lastSampleAt = this.startedAt
    const entries: (ManifestEntry & { absolutePath?: string })[] = []
    const scanDone = this.log.timer('send.scan', { roots: plan.roots.length })
    for (const root of plan.roots) {
      let items: ReturnType<typeof scanTree>
      try {
        items = scanTree(root.absolutePath)
      } catch (err) {
        // Okunamayan bir kök (izin yok / silinmiş) tüm aktarımı sessizce
        // boş bırakmasın — hangi kök, hangi errno olduğu loglanır.
        this.log.error('send.scan.rootFailed', err, { root: root.absolutePath })
        throw err
      }
      for (const item of items) {
        const relativePath = (item.relativePath.length > 0 ? `${root.namespacePrefix}/${item.relativePath}` : root.namespacePrefix).replace(/\\/g, '/')
        entries.push({ ...item, relativePath, absolutePath: joinAbsolute(root.absolutePath, item.relativePath, root.namespacePrefix, relativePath) })
      }
    }

    this.totalFiles = entries.filter((e) => e.kind === ItemKind.file).length
    this.totalBytes = entries.reduce((sum, e) => sum + (e.kind === ItemKind.file ? e.size : 0), 0)
    const largest = entries.reduce((m, e) => (e.size > m ? e.size : m), 0)
    scanDone({ entries: entries.length, files: this.totalFiles, bytes: this.totalBytes })
    if (resumeMap.size > 0) {
      const alreadyDone = [...resumeMap.values()].filter((f) => f.done).length
      const partialBytes = [...resumeMap.values()].reduce((sum, f) => sum + (f.done ? 0 : f.committed), 0)
      this.log.info('send.resume', {
        sessionId: resume?.sessionId,
        knownFiles: resumeMap.size,
        alreadyDone,
        partialBytes,
        partialHuman: humanBytes(partialBytes),
      })
    }
    this.log.info('send.begin', {
      files: this.totalFiles,
      dirs: entries.filter((e) => e.kind === ItemKind.directory).length,
      symlinks: entries.filter((e) => e.kind === ItemKind.symlink).length,
      totalBytes: this.totalBytes,
      totalHuman: humanBytes(this.totalBytes),
      largestFile: humanBytes(largest),
      chunkSize: humanBytes(TRANSFER_CONSTANTS.chunkSize),
      conflictPolicy: plan.conflictPolicy,
    })
    control.write(encodeJsonFrame(MessageType.manifest, entries.map(stripAbsolute)))
    this.log.debug('send.manifest.sent', { entries: entries.length })

    const progressTimer = setInterval(() => this.emitProgress(this.currentPath), 500)
    // Multiple entries stream concurrently, sharing the 4-channel pool via its
    // own round-robin — this is what actually keeps all 4 TCP channels busy
    // (previously one file finished, including its checksum/fileEnd round
    // trip, before the next one started, leaving channels idle in between).
    // The receiver already supports this: openFiles is a Map keyed by path,
    // so concurrent fileBegin/dataChunk/fileEnd streams for different files
    // interleave safely.
    const CONCURRENCY = TRANSFER_CONSTANTS.dataChannelCount
    let nextIndex = 0
    let aborted = false

    const runEntry = async (entry: (typeof entries)[number]): Promise<void> => {
      this.currentPath = entry.relativePath
      if (entry.kind === ItemKind.directory) {
        control.write(encodeJsonFrame(MessageType.directory, { relativePath: entry.relativePath }))
      } else if (entry.kind === ItemKind.symlink) {
        control.write(encodeJsonFrame(MessageType.symlink, { relativePath: entry.relativePath, linkTarget: entry.linkTarget }))
      } else if (resumeMap.get(entry.relativePath)?.done) {
        // Önceki denemede tamamlanıp checksum'ı doğrulanmış: tekrar gönderme.
        this.bytesTransferred += entry.size
        this.filesTransferred += 1
        this.log.info('send.file.alreadyDone', { path: entry.relativePath, size: entry.size })
        this.emitProgress(entry.relativePath)
      } else if (entry.size <= TRANSFER_CONSTANTS.smallFileBatchThreshold) {
        this.log.trace('send.file.small', { path: entry.relativePath, size: entry.size })
        const fd = openSync(entry.absolutePath!, 'r')
        const buf = Buffer.alloc(entry.size)
        readSync(fd, buf, 0, entry.size, 0)
        closeSync(fd)
        const checksum = createHash('sha256').update(buf).digest('hex')
        // Respect control-socket backpressure: a tree of thousands of small
        // files would otherwise queue unbounded in Node's write buffer.
        if (!control.write(encodeJsonFrame(MessageType.fileBatch, { relativePath: entry.relativePath, data: buf.toString('base64'), checksum }))) {
          await new Promise<void>((resolve) => control.once('drain', resolve))
        }
        this.bytesTransferred += entry.size
        this.filesTransferred += 1
        this.emitProgress(entry.relativePath)
      } else {
        const fileStart = Date.now()
        // Devam noktası chunk sınırına hizalanır: alıcı kesintisiz öneki
        // chunk bütünlüğünde tuttuğu için bu her zaman tam bölünür.
        const resumeFrom = Math.min(Math.max(resumeMap.get(entry.relativePath)?.committed ?? 0, 0), entry.size)
        const totalChunks = Math.ceil(entry.size / TRANSFER_CONSTANTS.chunkSize)
        this.log.info('send.file.begin', {
          path: entry.relativePath,
          size: entry.size,
          human: humanBytes(entry.size),
          chunks: totalChunks,
          resumeFrom,
          resumedHuman: resumeFrom > 0 ? humanBytes(resumeFrom) : undefined,
        })
        control.write(encodeJsonFrame(MessageType.fileBegin, { relativePath: entry.relativePath, size: entry.size, resumeFrom }))
        const fd = openSync(entry.absolutePath!, 'r')
        // Checksum her zaman dosyanın TAMAMI üzerinden hesaplanır. Sıfırdan
        // gönderirken okuma sırasında artımlı hesaplanır (ek okuma yok);
        // devam ederken atlanan kısım için ayrı bir akış geçişi gerekir.
        const hash = resumeFrom === 0 ? createHash('sha256') : null
        const precomputedChecksum = resumeFrom === 0 ? null : hashFileOnDisk(entry.absolutePath!)
        let offset = resumeFrom
        let chunkIndex = 0
        if (resumeFrom > 0) this.bytesTransferred += resumeFrom
        const buf = Buffer.alloc(TRANSFER_CONSTANTS.chunkSize)
        try {
          while (offset < entry.size) {
            if (this.cancelled || aborted) break
            const n = readSync(fd, buf, 0, Math.min(TRANSFER_CONSTANTS.chunkSize, entry.size - offset), offset)
            if (n <= 0) {
              // Dosya aktarım sırasında kısaldı/silindi: sessizce yarım
              // göndermek yerine açık hata.
              throw new Error(`Dosya beklenenden kısa: ${entry.relativePath} (${offset}/${entry.size} byte okundu)`)
            }
            const bytes = Buffer.from(buf.subarray(0, n))
            hash?.update(bytes)
            await channels.write(encodeDataChunk(entry.relativePath, offset, bytes))
            offset += n
            chunkIndex += 1
            this.bytesTransferred += n
            this.counters.chunksSent += 1
            // GB'lık dosyalarda her chunk'ı loglamak gürültü olur; ilerlemeyi
            // seyrek ama düzenli örnekle (ilk chunk + her %10 + son chunk).
            if (chunkIndex === 1 || chunkIndex === totalChunks || chunkIndex % Math.max(1, Math.floor(totalChunks / 10)) === 0) {
              const elapsed = (Date.now() - fileStart) / 1000
              this.log.debug('send.file.progress', {
                path: entry.relativePath,
                chunk: chunkIndex,
                of: totalChunks,
                offset,
                pct: Math.round((offset / entry.size) * 100),
                mbps: elapsed > 0 ? Math.round((offset / 1024 / 1024 / elapsed) * 10) / 10 : 0,
                rssMB: Math.round(process.memoryUsage().rss / 1024 / 1024),
              })
            }
          }
        } catch (err) {
          this.log.error('send.file.failed', err, {
            path: entry.relativePath,
            offset,
            size: entry.size,
            chunk: chunkIndex,
            of: totalChunks,
            channels: channels.stats(),
          })
          closeSync(fd)
          throw err
        }
        closeSync(fd)
        if (this.cancelled || aborted) {
          this.log.warn('send.file.aborted', { path: entry.relativePath, offset, size: entry.size, cancelled: this.cancelled })
          return
        }
        const checksum = precomputedChecksum ?? hash!.digest('hex')
        const ms = Date.now() - fileStart
        control.write(encodeJsonFrame(MessageType.fileEnd, { relativePath: entry.relativePath, checksum }))
        this.filesTransferred += 1
        this.log.info('send.file.end', {
          path: entry.relativePath,
          size: entry.size,
          sentBytes: entry.size - resumeFrom,
          ms,
          mbps: ms > 0 ? Math.round(((entry.size - resumeFrom) / 1024 / 1024 / (ms / 1000)) * 10) / 10 : 0,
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
            this.log.error('send.entry.failed', err, { path: entry.relativePath, kind: entry.kind, size: entry.size })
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
    const summary = this.summary()
    this.log.info('send.done', {
      ...summary,
      human: humanBytes(summary.bytesTransferred),
      mbps: summary.durationMs > 0 ? Math.round((summary.bytesTransferred / 1024 / 1024 / (summary.durationMs / 1000)) * 10) / 10 : 0,
      counters: { ...this.counters },
      channels: channels.stats(),
    })
    return summary
  }

  async receive(
    control: Socket,
    channels: DataChannelPool,
    receiveRoot: string,
    conflictPolicy: ConflictPolicy,
    appsMap: AppsDestMap | null = null,
    journal: ReceiveJournal = NO_JOURNAL,
  ): Promise<TransferSummary> {
    this.channels = channels
    this.startedAt = Date.now() // measure the transfer itself, not the pairing/confirmation wait
    this.lastSampleAt = this.startedAt
    const openFiles = new Map<string, OpenFile>()
    const manifestModes = new Map<string, number>() // relativePath -> POSIX mode bits from the manifest
    const finishedAwaitingChecksum = new Map<string, { partPath: string; destPath: string }>() // relativePath -> yollar
    const pendingChecksum = new Map<string, string>() // relativePath -> checksum (fileEnd arrived before the last chunk)
    // Chunks travel on separate sockets and can outrun their fileBegin frame
    // on the control socket — hold them per path until the writer opens.
    const pendingChunks = new Map<string, DataChunk[]>()
    // Sahipsiz chunk'lar (fileBegin'i beklemek üzere) sınırsız birikemez:
    // hiç fileBegin göndermeyen bozuk/kötü niyetli bir gönderici aksi halde
    // saniyeler içinde GB'larca RAM tükettirir.
    let pendingChunkBytes = 0
    const MAX_PENDING_CHUNK_BYTES = 8 * TRANSFER_CONSTANTS.chunkSize
    const declined = new Set<string>() // skipped/rejected files whose chunks must be dropped, not buffered
    const progressTimer = setInterval(() => this.emitProgress(this.currentPath), 500)
    this.log.info('receive.begin', { receiveRoot, conflictPolicy, appsMapped: appsMap !== null, resumable: journal.resumable })

    // The control channel (tiny 'complete' frame) can arrive before the 4
    // data channels — separate TCP connections — finish delivering a large
    // file's bytes. Closing on 'complete' alone would drop whatever hasn't
    // arrived yet, so completion only actually finishes once every file
    // has been written AND checksum-verified.
    let receivedComplete = false
    let settled = false
    const stallTimeoutMs = 30_000 // no frames for this long while incomplete = dead half-open connection
    let lastFrameAt = Date.now()

    return new Promise<TransferSummary>((resolvePromise, reject) => {
      // Closes and best-effort deletes partially written files — a truncated
      // file must never be left on disk looking delivered.
      /**
       * Yarım dosyaları kapatır. Oturum sürdürülebilirse (.qspart dosyaları
       * ve günlük korunur) silinmez — yeniden bağlanınca tam bu noktadan
       * devam edilir. Nihai hedef adında hiçbir zaman yarım dosya olmadığı
       * için "yarım dosya teslim edilmiş gibi görünmesin" güvencesi bozulmaz.
       */
      const closeOpenFiles = (deletePartials: boolean) => {
        if (openFiles.size > 0) {
          const files = [...openFiles.entries()].map(([path, f]) => ({ path, written: f.written, committed: f.committed, size: f.size }))
          if (deletePartials) this.log.warn('receive.discardPartials', { files })
          else this.log.warn('receive.keepPartials', { files, reason: 'oturum sürdürülebilir' })
        }
        for (const [relativePath, entry] of openFiles) {
          closeSync(entry.fd)
          journal.progress(relativePath, entry.committed)
          if (deletePartials) {
            try {
              unlinkSync(entry.partPath)
            } catch {
              // best effort
            }
          }
        }
        openFiles.clear()
        journal.flush()
      }
      const discardOpenFiles = () => closeOpenFiles(!journal.resumable)
      const finish = () => {
        if (settled) return
        settled = true
        clearInterval(progressTimer)
        clearInterval(watchdog)
        const complete = receivedComplete && this.filesTransferred + this.skipped.length >= this.totalFiles
        discardOpenFiles()
        if (complete) journal.finish()
        // Lost frames must never present as a clean success.
        if (receivedComplete && this.filesTransferred + this.skipped.length < this.totalFiles) {
          const msg = `Eksik dosya: ${this.totalFiles} bekleniyordu, ${this.filesTransferred} alındı`
          this.errors.push(msg)
          // Hangi dosyaların yarım kaldığı, kaç chunk'ın sahipsiz beklediği:
          // "neden eksik" sorusunun cevabı burada.
          this.log.error('receive.incomplete', new Error(msg), {
            resumable: journal.resumable,
            expectedFiles: this.totalFiles,
            gotFiles: this.filesTransferred,
            skipped: this.skipped.length,
            stillOpen: [...openFiles.keys()],
            awaitingChecksum: [...finishedAwaitingChecksum.keys()],
            pendingChecksum: [...pendingChecksum.keys()],
            orphanChunkPaths: [...pendingChunks.keys()],
            orphanChunks: [...pendingChunks.values()].reduce((a, q) => a + q.length, 0),
            bytes: this.bytesTransferred,
            totalBytes: this.totalBytes,
          })
        }
        this.emitProgress(this.currentPath)
        const summary = this.summary()
        this.log.info('receive.done', {
          ...summary,
          human: humanBytes(summary.bytesTransferred),
          mbps: summary.durationMs > 0 ? Math.round((summary.bytesTransferred / 1024 / 1024 / (summary.durationMs / 1000)) * 10) / 10 : 0,
          receivedComplete,
          counters: { ...this.counters },
          channels: channels.stats(),
        })
        resolvePromise(summary)
      }
      const maybeFinish = () => {
        if (receivedComplete && openFiles.size === 0 && pendingChecksum.size === 0 && finishedAwaitingChecksum.size === 0) finish()
      }
      const verifyAndFinalize = (relativePath: string, partPath: string, destPath: string, expectedChecksum: string) => {
        const t0 = Date.now()
        const actual = hashFileOnDisk(partPath)
        const ok = actual === expectedChecksum
        if (ok) {
          // Ancak burada nihai adına taşınır: hedefte hiçbir zaman
          // doğrulanmamış bir dosya görünmez.
          renameSync(partPath, destPath)
          applyMode(destPath, manifestModes.get(relativePath))
          journal.complete(relativePath)
          this.filesTransferred += 1
          this.log.info('receive.file.verified', { path: relativePath, ms: Date.now() - t0, checksum: expectedChecksum.slice(0, 16) })
        } else {
          this.counters.checksumFailures += 1
          this.errors.push(`Checksum uyuşmuyor: ${relativePath}`)
          // Beklenen/gerçekleşen özet + diskteki boyut: bozulmanın kaynağını
          // (eksik chunk mı, yanlış offset mi) ayırt etmeyi sağlar.
          this.log.error('receive.file.checksumMismatch', new Error('checksum mismatch'), {
            path: relativePath,
            dest: destPath,
            part: partPath,
            expected: expectedChecksum,
            actual,
            sizeOnDisk: safeSize(partPath),
          })
          try {
            // Bozuk parçayı sakla ma: devam etmek yerine baştan alınmalı.
            unlinkSync(partPath)
            journal.progress(relativePath, 0)
          } catch (err) {
            this.log.warn('receive.file.unlinkFailed', { part: partPath }, err)
          }
        }
        this.emitProgress(relativePath)
        maybeFinish()
      }
      // A half-open connection (no FIN/RST, e.g. Wi-Fi drop behind NAT) fires
      // neither 'close' nor 'error' — watch for frame silence instead.
      const watchdog = setInterval(() => {
        if (Date.now() - lastFrameAt >= stallTimeoutMs) {
          this.errors.push('Bağlantı zaman aşımına uğradı (veri akışı durdu)')
          this.log.error('receive.stalled', new Error('no frames for ' + stallTimeoutMs + 'ms'), {
            silentMs: Date.now() - lastFrameAt,
            bytes: this.bytesTransferred,
            totalBytes: this.totalBytes,
            at: this.currentPath,
            stillOpen: [...openFiles.entries()].map(([path, f]) => ({ path, written: f.written, size: f.size })),
            orphanChunks: [...pendingChunks.values()].reduce((a, q) => a + q.length, 0),
            controlDestroyed: control.destroyed,
            channels: channels.stats(),
            lastChannelError: channels.lastError() ? describeError(channels.lastError()) : null,
          })
          finish()
        }
      }, stallTimeoutMs)
      const writeChunk = (relativePath: string, entry: OpenFile, chunk: DataChunk) => {
        if (chunk.offset + chunk.bytes.length <= entry.committed) return // yinelenen chunk: zaten kalıcı
        try {
          writeSync(entry.fd, chunk.bytes, 0, chunk.bytes.length, chunk.offset)
        } catch (err) {
          // ENOSPC / EIO burada yakalanır — GB'lık aktarımlarda en sık
          // görülen gerçek başarısızlık sebebi disk dolması.
          this.log.error('receive.write.failed', err, {
            path: relativePath,
            dest: entry.partPath,
            offset: chunk.offset,
            bytes: chunk.bytes.length,
            written: entry.written,
            size: entry.size,
          })
          throw err
        }
        this.counters.chunksReceived += 1
        // Kesintisiz öneki ilerlet: chunk'lar 4 paralel kanaldan sırasız
        // gelebilir, devam noktası yalnızca delik olmayan kısım olabilir.
        entry.gaps.set(chunk.offset, chunk.bytes.length)
        for (;;) {
          const len = entry.gaps.get(entry.committed)
          if (len === undefined) break
          entry.gaps.delete(entry.committed)
          entry.committed += len
        }
        journal.progress(relativePath, entry.committed)
        entry.written += chunk.bytes.length
        this.bytesTransferred += chunk.bytes.length
        this.currentPath = relativePath
        if (entry.written >= entry.size) {
          closeSync(entry.fd)
          this.log.info('receive.file.written', { path: relativePath, size: entry.size, human: humanBytes(entry.size) })
          openFiles.delete(relativePath)
          const checksum = pendingChecksum.get(relativePath)
          if (checksum) {
            pendingChecksum.delete(relativePath)
            verifyAndFinalize(relativePath, entry.partPath, entry.destPath, checksum)
          } else {
            finishedAwaitingChecksum.set(relativePath, { partPath: entry.partPath, destPath: entry.destPath })
          }
        }
      }

      const handleFrame = (frame: Frame) => {
        lastFrameAt = Date.now()
        try {
          if (frame.type === MessageType.dataChunk) {
            const chunk = decodeDataChunk(frame.payload)
            const entry = openFiles.get(chunk.relativePath)
            if (entry) {
              writeChunk(chunk.relativePath, entry, chunk)
            } else if (!declined.has(chunk.relativePath)) {
              // Chunk beat its fileBegin here — buffer until the writer opens.
              const queue = pendingChunks.get(chunk.relativePath)
              if (queue) queue.push(chunk)
              else pendingChunks.set(chunk.relativePath, [chunk])
              pendingChunkBytes += chunk.bytes.length
              this.counters.chunksBuffered += 1
              if (pendingChunkBytes > MAX_PENDING_CHUNK_BYTES) {
                const err = new Error(`Sahipsiz veri sınırı aşıldı: ${pendingChunkBytes} bayt, fileBegin hiç gelmedi`)
                this.log.error('receive.chunk.orphanOverflow', err, {
                  bufferedBytes: pendingChunkBytes,
                  limit: MAX_PENDING_CHUNK_BYTES,
                  paths: [...pendingChunks.keys()].slice(0, 5),
                })
                this.errors.push(String(err))
                pendingChunks.clear()
                pendingChunkBytes = 0
                finish()
                return
              }
              const depth = (pendingChunks.get(chunk.relativePath) ?? []).length
              // Sınırsız büyüyen bir kuyruk = fileBegin hiç gelmedi demektir;
              // bellek şişmeden önce görünür olmalı.
              if (depth === 1 || depth % 32 === 0) {
                this.log.warn('receive.chunk.orphanBuffered', { path: chunk.relativePath, depth, offset: chunk.offset })
              }
            } else {
              this.log.trace('receive.chunk.dropped', { path: chunk.relativePath, reason: 'declined' })
            }
            return
          }

          const json = frame.payload.length > 0 ? JSON.parse(frame.payload.toString('utf8')) : null

          switch (frame.type) {
            case MessageType.manifest: {
              const entries = json as ManifestEntry[]
              this.totalFiles = entries.filter((e) => e.kind === ItemKind.file).length
              this.totalBytes = entries.reduce((sum, e) => sum + (e.kind === ItemKind.file ? e.size : 0), 0)
              for (const e of entries) if (typeof e.mode === 'number') manifestModes.set(e.relativePath, e.mode)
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
              const r = resolveOrSkip(json.relativePath, receiveRoot, this.skipped, appsMap)
              if (r) {
                mkdirSync(r.dest, { recursive: true })
                applyMode(r.dest, manifestModes.get(json.relativePath))
              }
              break
            }
            case MessageType.symlink: {
              const r = resolveOrSkip(json.relativePath, receiveRoot, this.skipped, appsMap)
              if (r) {
                const linkTarget = typeof json.linkTarget === 'string' ? json.linkTarget : ''
                // Only recreate links that stay inside the same root — an
                // absolute or escaping target would let a paired sender point
                // (and later write) outside it.
                if (linkTarget && !isAbsolute(linkTarget) && isWithinRoot(r.root, resolve(dirname(r.dest), linkTarget))) {
                  try {
                    mkdirSync(dirname(r.dest), { recursive: true })
                    try {
                      unlinkSync(r.dest) // replace policy: refresh an existing link
                    } catch {
                      // best effort
                    }
                    symlinkSync(linkTarget, r.dest)
                  } catch (err) {
                    this.errors.push(`symlink ${json.relativePath}: ${String(err)}`)
                  }
                } else {
                  this.skipped.push(json.relativePath)
                }
              }
              break
            }
            case MessageType.fileBatch: {
              const r = resolveOrSkip(json.relativePath, receiveRoot, this.skipped, appsMap)
              if (r && !shouldSkipExisting(r.dest, conflictPolicy, this.skipped, json.relativePath) && mappedWriteAllowed(r, json.relativePath, this.skipped)) {
                const buf = Buffer.from(json.data, 'base64')
                this.currentPath = json.relativePath
                const actual = createHash('sha256').update(buf).digest('hex')
                if (actual !== json.checksum) {
                  this.counters.checksumFailures += 1
                  this.errors.push(`Checksum uyuşmuyor: ${json.relativePath}`)
                  this.log.error('receive.batch.checksumMismatch', new Error('checksum mismatch'), {
                    path: json.relativePath,
                    expected: json.checksum,
                    actual,
                    bytes: buf.length,
                  })
                  try {
                    unlinkSync(r.dest) // align with mobile: no corrupt/stale residue at the destination
                  } catch {
                    // best effort
                  }
                } else {
                  mkdirSync(dirname(r.dest), { recursive: true })
                  const fd = openSync(r.dest, 'w')
                  writeSync(fd, buf, 0, buf.length, 0)
                  closeSync(fd)
                  applyMode(r.dest, manifestModes.get(json.relativePath))
                  this.bytesTransferred += buf.length
                  this.filesTransferred += 1
                }
                this.emitProgress(json.relativePath)
              }
              break
            }
            case MessageType.fileBegin: {
              const r = resolveOrSkip(json.relativePath, receiveRoot, this.skipped, appsMap)
              if (r && !shouldSkipExisting(r.dest, conflictPolicy, this.skipped, json.relativePath) && mappedWriteAllowed(r, json.relativePath, this.skipped)) {
                mkdirSync(dirname(r.dest), { recursive: true })
                const partPath = `${r.dest}${TRANSFER_CONSTANTS.partSuffix}`
                const requestedResume = typeof json.resumeFrom === 'number' ? json.resumeFrom : 0
                // Göndericinin devam noktası ancak diskteki parça dosyası o
                // kadar bayt taşıyorsa kabul edilir; aksi halde baştan alınır.
                const onDisk = requestedResume > 0 ? (safeSize(partPath) ?? 0) : 0
                const resumeFrom = Math.min(requestedResume, onDisk)
                let fd: number
                if (resumeFrom > 0) {
                  fd = openSync(partPath, 'r+')
                  // Kesintisiz önekin ötesindeki (delikli) baytları at.
                  ftruncateSync(fd, resumeFrom)
                } else {
                  fd = openSync(partPath, 'w')
                }
                this.currentPath = json.relativePath
                const entry: OpenFile = { fd, destPath: r.dest, partPath, size: json.size, written: resumeFrom, committed: resumeFrom, gaps: new Map() }
                openFiles.set(json.relativePath, entry)
                journal.begin(json.relativePath, json.size, r.dest)
                journal.progress(json.relativePath, resumeFrom)
                this.log.info('receive.file.begin', {
                  path: json.relativePath,
                  size: json.size,
                  human: humanBytes(json.size),
                  dest: r.dest,
                  mapped: r.mapped,
                  resumeFrom,
                  requestedResume,
                  partOnDisk: onDisk,
                })
                if (requestedResume > resumeFrom) {
                  this.log.warn('receive.resume.rejected', { path: json.relativePath, requestedResume, partOnDisk: onDisk, reason: 'parça dosyası beklenenden kısa' })
                }
                this.emitProgress(json.relativePath)
                const queued = pendingChunks.get(json.relativePath)
                if (queued) {
                  pendingChunks.delete(json.relativePath)
                  pendingChunkBytes -= queued.reduce((sum, c) => sum + c.bytes.length, 0)
                  this.log.debug('receive.file.replayOrphans', { path: json.relativePath, chunks: queued.length })
                  for (const chunk of queued) writeChunk(json.relativePath, entry, chunk)
                }
              } else {
                this.counters.filesSkipped += 1
                const droppedQueue = pendingChunks.get(json.relativePath) ?? []
                const dropped = droppedQueue.length
                pendingChunkBytes -= droppedQueue.reduce((sum, c) => sum + c.bytes.length, 0)
                // "Neden atlandı" ayrımı: yol sanitizasyonu mu, çakışma politikası mı,
                // yoksa mapped-root güvenlik kontrolü mü reddetti.
                this.log.warn('receive.file.declined', {
                  path: json.relativePath,
                  reason: !r ? 'path-rejected' : existsSync(r.dest) && conflictPolicy === ConflictPolicy.skip ? 'conflict-skip' : 'mapped-root-denied',
                  droppedChunks: dropped,
                })
                declined.add(json.relativePath)
                pendingChunks.delete(json.relativePath)
              }
              break
            }
            case MessageType.fileEnd: {
              const paths = finishedAwaitingChecksum.get(json.relativePath)
              if (paths) {
                finishedAwaitingChecksum.delete(json.relativePath)
                verifyAndFinalize(json.relativePath, paths.partPath, paths.destPath, json.checksum)
              } else if (openFiles.has(json.relativePath)) {
                pendingChecksum.set(json.relativePath, json.checksum)
              }
              break
            }
            case MessageType.error: {
              this.errors.push(json.message)
              // Karşı taraftaki hata: bizim tarafta hiçbir şey bozuk değilken
              // aktarımın neden yarıda kaldığını açıklar.
              this.log.error('receive.peerReportedError', new Error(String(json.message)), { at: this.currentPath })
              break
            }
            case MessageType.complete: {
              receivedComplete = true
              this.log.debug('receive.complete.frame', {
                files: this.filesTransferred,
                totalFiles: this.totalFiles,
                stillOpen: openFiles.size,
                awaitingChecksum: finishedAwaitingChecksum.size,
                pendingChecksum: pendingChecksum.size,
              })
              maybeFinish()
              break
            }
            case MessageType.cancel: {
              this.log.warn('receive.cancelled.byPeer', { at: this.currentPath, bytes: this.bytesTransferred })
              this.errors.push('İptal edildi')
              // Kullanıcı iptali sürdürülebilir bir kesinti değildir: yarım
              // dosyalar ve oturum kaydı silinir.
              closeOpenFiles(true)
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

      const controlDecoder = new FrameDecoder()
      control.on('data', (chunk) => {
        try {
          controlDecoder.push(chunk, handleFrame)
        } catch (err) {
          // Kontrol akışı bozulduysa devamını çözmenin anlamı yok: bağlantıyı
          // düşür, aktarım eksik-dosya kontrolünden hata olarak çıksın.
          this.log.error('receive.control.decodeFailed', err, { chunkBytes: chunk.length })
          this.errors.push(String(err))
          control.destroy()
        }
      })
      control.on('error', (err) => {
        if (settled) return
        settled = true
        this.log.error('receive.control.error', err, {
          bytes: this.bytesTransferred,
          totalBytes: this.totalBytes,
          stillOpen: [...openFiles.keys()],
          channels: channels.stats(),
        })
        clearInterval(progressTimer)
        clearInterval(watchdog)
        discardOpenFiles()
        reject(err)
      })
      control.on('close', () => {
        // Peer went away mid-transfer: without this the promise (and the
        // progress timer) would hang forever waiting for missing frames.
        if (settled) return
        this.errors.push('Bağlantı beklenmedik şekilde kapandı')
        this.log.error('receive.control.closedEarly', new Error('control socket closed before completion'), {
          receivedComplete,
          bytes: this.bytesTransferred,
          totalBytes: this.totalBytes,
          files: this.filesTransferred,
          totalFiles: this.totalFiles,
          stillOpen: [...openFiles.keys()],
          channels: channels.stats(),
        })
        finish()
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

/** Diskteki dosyanın SHA-256'sını akışkan biçimde hesaplar (GB'lık dosyalarda bellek sabit kalır). */
function hashFileOnDisk(destPath: string): string {
  const hash = createHash('sha256')
  const fd = openSync(destPath, 'r')
  const buf = Buffer.alloc(1024 * 1024)
  let bytesRead: number
  try {
    do {
      bytesRead = readSync(fd, buf, 0, buf.length, null)
      if (bytesRead > 0) hash.update(buf.subarray(0, bytesRead))
    } while (bytesRead > 0)
  } finally {
    closeSync(fd)
  }
  return hash.digest('hex')
}

function safeSize(path: string): number | null {
  try {
    return statSync(path).size
  } catch {
    return null
  }
}

interface ResolvedDest {
  dest: string
  root: string // the containment root dest was resolved under (session root or one __apps__ family root)
  mapped: boolean
}

function resolveOrSkip(relativePath: string, receiveRoot: string, skipped: string[], appsMap: AppsDestMap | null): ResolvedDest | null {
  // __apps__/<family>/<rest> maps OUTSIDE the session root (apps sessions on
  // darwin only). The prefix is inspected on the RAW path — sanitize applies
  // to the remainder only. Without an active map it falls through below and
  // "__apps__" behaves like any folder name.
  if (appsMap) {
    const m = /^__apps__\/(Applications|AppSupport|Preferences|Containers)\/(.+)$/.exec(relativePath)
    if (m) {
      const root = appsMap[m[1] as keyof AppsDestMap]
      const rest = sanitizeRelativePath(m[2])
      const dest = rest ? resolveDestination(root, rest) : null
      if (!dest) {
        skipped.push(relativePath)
        return null
      }
      return { dest, root, mapped: true }
    }
  }
  const sanitized = sanitizeRelativePath(relativePath)
  const dest = sanitized ? resolveDestination(receiveRoot, sanitized) : null
  if (!dest) {
    skipped.push(relativePath)
    return null
  }
  return { dest, root: receiveRoot, mapped: false }
}

/** darwin fidelity: restore POSIX permission bits once an item is fully written (best-effort). */
function applyMode(dest: string, mode: number | undefined): void {
  if (process.platform !== 'darwin' || mode === undefined) return
  // mode 0 = "gönderen izin bitlerini bilmiyor" (mobil istemciler böyle
  // gönderir). Bunu birebir uygulamak dosyayı chmod 000 yapar ve alınan
  // dosya sahibi tarafından bile okunamaz hale gelir.
  if ((mode & 0o7777) === 0) return
  try {
    chmodSync(dest, mode & 0o7777)
  } catch {
    // best effort
  }
}

/**
 * Mapped-root writes land in sensitive places (~/Library, /Applications), so
 * a file open must not traverse a symlinked ancestor out of its root: realpath
 * the deepest existing ancestor and require it still inside the root's realpath.
 */
function mappedWriteAllowed(r: ResolvedDest, relativePath: string, skipped: string[]): boolean {
  if (!r.mapped) return true
  let dir = dirname(r.dest)
  while (!existsSync(dir)) {
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  try {
    if (isWithinRoot(realpathSync(r.root), realpathSync(dir))) return true
  } catch {
    // fall through to skip
  }
  skipped.push(relativePath)
  return false
}

function shouldSkipExisting(dest: string, policy: ConflictPolicy, skipped: string[], relativePath: string): boolean {
  if (policy === ConflictPolicy.skip && existsSync(dest)) {
    skipped.push(relativePath)
    return true
  }
  return false
}

function joinAbsolute(rootAbs: string, itemRel: string, _prefix: string, _fullRel: string): string {
  return itemRel.length > 0 ? `${rootAbs}/${itemRel}` : rootAbs
}

function stripAbsolute(entry: ManifestEntry & { absolutePath?: string }): ManifestEntry {
  const { absolutePath: _drop, ...rest } = entry
  return rest
}
