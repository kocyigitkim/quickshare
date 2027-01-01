// React Native tarafının log çıkışları:
//  - RingBufferSink: son N kayıt bellekte; kullanıcı "logları paylaş" dediğinde
//    ya da bir aktarım hata verdiğinde tek dosyaya döküp paylaşmak için.
//  - FileSink: <CacheDir>/quickshare-logs/quickshare.jsonl (toplu yazım, boyut sınırlı).
//  - ConsoleSink: Metro / `adb logcat` / Xcode konsolunda canlı takip.
//
// Cihazda gerçek testte log almanın yolu:
//   Android: adb logcat -s ReactNativeJS:V | grep quickshare
//   iOS:     xcrun simctl spawn booted log stream --predicate 'processImagePath CONTAINS "QuickShare"'
//   ya da dumpLogs() ile üretilen dosyayı paylaş.

import RNFetchBlob from 'react-native-blob-util'
import { Platform } from 'react-native'
import { ConsoleSink, RingBufferSink, formatJsonLine, logRoot, type LogLevel, type LogRecord, type LogSink } from '../shared/logger'

const LOG_DIR = `${RNFetchBlob.fs.dirs.CacheDir}/quickshare-logs`
const LOG_FILE = `${LOG_DIR}/quickshare.jsonl`
const MAX_BYTES = 8 * 1024 * 1024

/**
 * Dosyaya yazım toplu (batched) yapılır: her log satırında bir native
 * çağrı yapmak, saniyede binlerce chunk logu olan bir aktarımda JS
 * thread'ini kilitler.
 */
class BatchedFileSink implements LogSink {
  private queue: string[] = []
  private bytes = 0
  private timer: ReturnType<typeof setTimeout> | null = null
  private writing = false
  private ready: Promise<void>

  constructor(private readonly filePath: string) {
    this.ready = (async () => {
      if (!(await RNFetchBlob.fs.exists(LOG_DIR))) await RNFetchBlob.fs.mkdir(LOG_DIR)
      if (!(await RNFetchBlob.fs.exists(filePath))) await RNFetchBlob.fs.writeFile(filePath, '', 'utf8')
      else {
        const stat = await RNFetchBlob.fs.stat(filePath)
        this.bytes = Number(stat.size) || 0
        if (this.bytes > MAX_BYTES) {
          await RNFetchBlob.fs.writeFile(filePath, '', 'utf8')
          this.bytes = 0
        }
      }
    })().catch(() => {})
  }

  write(record: LogRecord): void {
    this.queue.push(formatJsonLine(record))
    if (this.queue.length >= 200) void this.drain()
    else if (!this.timer) this.timer = setTimeout(() => void this.drain(), 1000)
  }

  async flush(): Promise<void> {
    await this.drain()
  }

  async close(): Promise<void> {
    await this.drain()
  }

  private async drain(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (this.writing || this.queue.length === 0) return
    this.writing = true
    const batch = this.queue
    this.queue = []
    const payload = `${batch.join('\n')}\n`
    try {
      await this.ready
      if (this.bytes > MAX_BYTES) {
        await RNFetchBlob.fs.writeFile(this.filePath, '', 'utf8')
        this.bytes = 0
      }
      await RNFetchBlob.fs.appendFile(this.filePath, payload, 'utf8')
      this.bytes += payload.length
    } catch {
      // Log yazımı hiçbir koşulda uygulamayı düşürmemeli.
    } finally {
      this.writing = false
      if (this.queue.length > 0) void this.drain()
    }
  }
}

export const logRing = new RingBufferSink(3000)
let fileSink: BatchedFileSink | null = null
let installed = false

export function setupLogging(options: { level?: LogLevel; toFile?: boolean; toConsole?: boolean } = {}): void {
  if (installed) return
  installed = true
  logRoot.setLevel(options.level ?? (__DEV__ ? 'debug' : 'info'))
  logRoot.addSink(logRing)
  if (options.toConsole ?? true) logRoot.addSink(new ConsoleSink(true))
  if (options.toFile ?? true) {
    fileSink = new BatchedFileSink(LOG_FILE)
    logRoot.addSink(fileSink)
  }
  logRoot.logger('app').info('log.ready', {
    level: logRoot.getLevel(),
    file: LOG_FILE,
    platform: Platform.OS,
    version: String(Platform.Version),
  })
}

export function logFilePath(): string {
  return LOG_FILE
}

export async function flushLogs(): Promise<void> {
  await fileSink?.flush()
}

/**
 * Son kayıtları tek bir paylaşılabilir dosyaya döker.
 * `sid` verilirse yalnızca o aktarım oturumunun satırları yazılır —
 * "şu aktarım neden başarısız oldu" sorusunun tam kaydı.
 */
export async function dumpLogs(sid?: string): Promise<string> {
  await flushLogs()
  const target = `${LOG_DIR}/quickshare-dump${sid ? `-${sid}` : ''}.jsonl`
  const body = logRing
    .snapshot(sid)
    .map((r) => formatJsonLine(r))
    .join('\n')
  if (!(await RNFetchBlob.fs.exists(LOG_DIR))) await RNFetchBlob.fs.mkdir(LOG_DIR)
  await RNFetchBlob.fs.writeFile(target, `${body}\n`, 'utf8')
  return target
}
