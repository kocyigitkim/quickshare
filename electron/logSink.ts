// Masaüstü (Electron/Node) tarafının log çıkışları:
//  - JSONL dosya sink'i (döndürmeli), varsayılan <userData>/logs/quickshare-<pid>.jsonl
//  - konsol sink'i (geliştirme / test)
//  - süreç genelinde yakalanmamış hata/rejection kancaları
//
// Ortam değişkenleri:
//   QUICKSHARE_LOG_LEVEL = trace|debug|info|warn|error   (varsayılan: dev'de debug, üretimde info)
//   QUICKSHARE_LOG_DIR   = log dosyalarının yazılacağı dizin
//   QUICKSHARE_LOG_CONSOLE = 1|0                          (varsayılan: dev'de 1)

import { createWriteStream, mkdirSync, readdirSync, renameSync, statSync, unlinkSync, type WriteStream } from 'node:fs'
import { join } from 'node:path'
import { hostname, platform, release, totalmem } from 'node:os'
import { ConsoleSink, formatJsonLine, logRoot, type LogLevel, type LogRecord, type LogSink } from '../shared/logger.js'

export class FileSink implements LogSink {
  private stream: WriteStream
  private bytesWritten = 0

  constructor(
    readonly filePath: string,
    private readonly maxBytes = 32 * 1024 * 1024,
  ) {
    this.stream = createWriteStream(filePath, { flags: 'a' })
    // Disk dolduğunda / dosya silindiğinde log yazımı uygulamayı düşürmemeli.
    this.stream.on('error', () => {})
  }

  write(record: LogRecord): void {
    const line = `${formatJsonLine(record)}\n`
    this.bytesWritten += Buffer.byteLength(line)
    this.stream.write(line)
    if (this.bytesWritten >= this.maxBytes) this.rotate()
  }

  /**
   * İki kuşaklı döndürme: mevcut dosya `.1` olur, yenisi baştan yazılır.
   * Eskiden aynı dosya truncate ediliyordu — 32 MB dolduğu anda TÜM geçmiş
   * kayboluyordu, yani bir hata raporu istendiğinde tam da olayın öncesi
   * silinmiş olabiliyordu.
   *
   * Sıra önemli: rename'den sonra eski akışın dosya tanıtıcısı POSIX'te hâlâ
   * geçerlidir ve kalan satırlarını `.1` dosyasına yazmayı bitirir. Windows
   * açık dosyanın yeniden adlandırılmasına izin vermez; orada rename sessizce
   * başarısız olur ve davranış eskisi gibi (tek dosya) kalır.
   */
  private rotate(): void {
    const previous = this.stream
    this.bytesWritten = 0
    try {
      renameSync(this.filePath, `${this.filePath}.1`)
    } catch {
      // best effort
    }
    this.stream = createWriteStream(this.filePath, { flags: 'w' })
    this.stream.on('error', () => {})
    previous.end()
  }


  flush(): Promise<void> {
    return new Promise((resolve) => {
      if (this.stream.writableLength === 0) return resolve()
      this.stream.once('drain', () => resolve())
      setTimeout(resolve, 500).unref?.()
    })
  }

  close(): Promise<void> {
    return new Promise((resolve) => this.stream.end(resolve))
  }
}

export interface LogSetupResult {
  filePath: string | null
  level: LogLevel
}

let installed = false

/**
 * Log altyapısını kurar. Birden fazla çağrılırsa ilk sonucu döndürür
 * (main.ts + test koşucusu ikisi de çağırabilir).
 */
export function setupLogging(options: { userDataDir?: string; isDev?: boolean } = {}): LogSetupResult {
  const level = (process.env.QUICKSHARE_LOG_LEVEL as LogLevel | undefined) ?? (options.isDev ? 'debug' : 'info')
  if (installed) return { filePath: currentFilePath, level: logRoot.getLevel() }
  installed = true
  logRoot.setLevel(level)

  const wantConsole = process.env.QUICKSHARE_LOG_CONSOLE ? process.env.QUICKSHARE_LOG_CONSOLE !== '0' : Boolean(options.isDev)
  if (wantConsole) logRoot.addSink(new ConsoleSink(true))

  const dir = process.env.QUICKSHARE_LOG_DIR ?? (options.userDataDir ? join(options.userDataDir, 'logs') : null)
  if (dir) {
    try {
      mkdirSync(dir, { recursive: true })
      pruneOldLogs(dir, 10)
      currentFilePath = join(dir, `quickshare-${process.pid}.jsonl`)
      logRoot.addSink(new FileSink(currentFilePath))
    } catch {
      currentFilePath = null
    }
  }

  installProcessHooks()

  logRoot.logger('app').info('log.ready', {
    level,
    file: currentFilePath,
    pid: process.pid,
    node: process.version,
    platform: platform(),
    release: release(),
    host: hostname(),
    totalMemMB: Math.round(totalmem() / 1024 / 1024),
  })
  return { filePath: currentFilePath, level }
}

let currentFilePath: string | null = null

export function currentLogFile(): string | null {
  return currentFilePath
}

function pruneOldLogs(dir: string, keep: number): void {
  const files = readdirSync(dir)
    .filter((f) => f.startsWith('quickshare-') && f.endsWith('.jsonl'))
    .map((f) => ({ f, mtime: statSync(join(dir, f)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime)
  for (const { f } of files.slice(keep)) {
    try {
      unlinkSync(join(dir, f))
    } catch {
      // best effort
    }
  }
}

function installProcessHooks(): void {
  const l = logRoot.logger('process')
  process.on('uncaughtException', (err) => l.error('uncaughtException', err))
  process.on('unhandledRejection', (reason) => l.error('unhandledRejection', reason))
  process.on('warning', (w) => l.warn('nodeWarning', { name: w.name, message: w.message }))
}
