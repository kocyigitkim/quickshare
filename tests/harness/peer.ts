// Test tarafındaki eş (peer) istemcisi: bir koşucu sürecini başlatır,
// komut gönderir, olayları toplar. Bir test başarısız olduğunda
// `formatDiagnostics()` o eşin yapılandırılmış log akışını basar —
// "nerede, neden" sorusunun cevabı doğrudan test çıktısında olur.

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { formatPretty, type LogRecord } from '../../shared/logger.js'
import type { Command, Event } from './runnerProtocol.js'

const here = resolve(fileURLToPath(import.meta.url), '..')
const BUILD = resolve(here, '../.build')

export type Stack = 'desktop' | 'mobile'

export interface PeerOptions {
  name: string
  stack: Stack
  portBase: number
  discoveryPort: number
  workDir: string
  /** mobil eşin taklit ettiği platform — log/rapor ayrımı için. */
  platform?: 'ios' | 'android'
  autoAccept?: boolean
  logLevel?: 'trace' | 'debug' | 'info' | 'warn' | 'error'
  confirmTimeoutMs?: number
  /** Koşucu loglarını canlı olarak terminale de bas. */
  echo?: boolean
}

export interface SessionView {
  peerId: string
  peerName: string
  direction: 'send' | 'receive'
  state: string
  progress: { bytesTransferred: number; totalBytes: number; filesTransferred: number; totalFiles: number; bytesPerSecond: number; channelBytes: number[] } | null
  pairingCode: string | null
  errors: string[]
}

export interface Summary {
  filesTransferred: number
  bytesTransferred: number
  durationMs: number
  skipped: string[]
  errors: string[]
}

export class Peer {
  private proc!: ChildProcessWithoutNullStreams
  private nextId = 1
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  readonly logs: LogRecord[] = []
  readonly sessions: SessionView[] = []
  readonly completions: { peerId: string; summary: Summary }[] = []
  readonly peerErrors: { peerId: string; message: string }[] = []
  readonly fatals: { message: string; stack?: string }[] = []
  /** Koşucunun stderr satırları (uyarılar dahil) — teşhis için saklanır. */
  readonly stderr: string[] = []
  identityId = ''
  deviceName = ''
  /** Koşucunun kendi bildirdiği yığın/platform — testin doğru süreci konuşturduğunun kanıtı. */
  reportedStack: Stack | null = null
  reportedPlatform = ''
  receiveBase = ''
  readonly receiveDir: string

  constructor(readonly options: PeerOptions) {
    this.receiveDir = join(options.workDir, 'recv')
  }

  static async start(options: PeerOptions): Promise<Peer> {
    const peer = new Peer(options)
    await peer.launch()
    return peer
  }

  private launch(): Promise<void> {
    const o = this.options
    const userData = join(o.workDir, 'userData')
    const cacheDir = join(o.workDir, 'cache')
    mkdirSync(userData, { recursive: true })
    mkdirSync(this.receiveDir, { recursive: true })
    mkdirSync(cacheDir, { recursive: true })

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      QUICKSHARE_PORT_BASE: String(o.portBase),
      QS_DISCOVERY_PORT: String(o.discoveryPort),
      QUICKSHARE_USER_DATA: userData,
      QS_RECEIVE_DIR: this.receiveDir,
      QS_DOC_DIR: this.receiveDir,
      QS_CACHE_DIR: cacheDir,
      QS_STORAGE_FILE: join(userData, 'async-storage.json'),
      QS_DEVICE_NAME: o.name,
      QS_FAKE_PLATFORM: o.platform ?? 'ios',
      QS_AUTO_ACCEPT: o.autoAccept === false ? '0' : '1',
      QUICKSHARE_LOG_LEVEL: o.logLevel ?? 'debug',
      QS_RUNNER_CONSOLE: '0',
      QUICKSHARE_LOG_CONSOLE: '0',
      HOSTNAME: o.name,
    }
    if (o.confirmTimeoutMs) env.QS_CONFIRM_TIMEOUT_MS = String(o.confirmTimeoutMs)

    const script = join(BUILD, o.stack === 'desktop' ? 'desktopRunner.mjs' : 'mobileRunner.mjs')
    // Masaüstü kimliği hostname()'den gelir; süreç adını isimle eşleştirmek
    // için --title yerine ortamdan gelen HOSTNAME'i kullanamayız, bu yüzden
    // cihaz adı ayrımı log/rapor tarafında portBase ile de yapılabilir.
    this.proc = spawn(process.execPath, ['--max-old-space-size=512', script], { env, stdio: ['pipe', 'pipe', 'pipe'] })

    createInterface({ input: this.proc.stdout }).on('line', (line) => this.onLine(line))
    createInterface({ input: this.proc.stderr }).on('line', (line) => {
      this.stderr.push(line)
      // Node'un kendi uyarıları (deprecation, MaxListeners…) testi düşürmemeli;
      // yalnızca gerçek çökme izleri ölümcül sayılır.
      if (!/^\(node:\d+\)/.test(line) && !/^\(Use `node --trace/.test(line)) this.fatals.push({ message: `[stderr] ${line}` })
      if (this.options.echo) console.error(`[${this.options.name}] ${line}`)
    })

    return new Promise((resolvePromise, reject) => {
      const timer = setTimeout(() => reject(new Error(`${o.name}: koşucu ${o.stack} 20sn içinde hazır olmadı. stderr: ${this.fatals.map((f) => f.message).join('\n')}`)), 20000)
      this.readyResolve = () => {
        clearTimeout(timer)
        resolvePromise()
      }
      this.proc.on('exit', (code) => {
        clearTimeout(timer)
        if (!this.identityId) reject(new Error(`${o.name}: koşucu ${code} koduyla çıktı. stderr:\n${this.fatals.map((f) => f.message).join('\n')}`))
      })
    })
  }

  private readyResolve: (() => void) | null = null

  private onLine(line: string): void {
    let event: Event
    try {
      event = JSON.parse(line) as Event
    } catch {
      this.fatals.push({ message: `[unparsed] ${line}` })
      return
    }
    switch (event.ev) {
      case 'ready':
        this.reportedStack = event.stack
        this.reportedPlatform = event.platform
        this.identityId = event.identityId
        this.deviceName = event.deviceName
        this.receiveBase = event.receiveBase
        this.readyResolve?.()
        break
      case 'log':
        this.logs.push(event.record)
        if (this.options.echo) console.log(`[${this.options.name}] ${formatPretty(event.record)}`)
        break
      case 'sessions':
        this.sessions.length = 0
        this.sessions.push(...(event.sessions as SessionView[]))
        break
      case 'complete':
        this.completions.push({ peerId: event.peerId, summary: event.summary as Summary })
        break
      case 'peerError':
        this.peerErrors.push({ peerId: event.peerId, message: event.message })
        break
      case 'fatal':
        this.fatals.push(event.error)
        break
      case 'result': {
        const p = this.pending.get(event.id)
        if (!p) return
        this.pending.delete(event.id)
        if (event.ok) p.resolve(event.value)
        else {
          const err = new Error(event.error.message)
          err.stack = event.error.stack ?? err.stack
          p.reject(err)
        }
        break
      }
    }
  }

  send<T = unknown>(cmd: Omit<Command, 'id'>): Promise<T> {
    const id = this.nextId++
    return new Promise<T>((resolvePromise, reject) => {
      this.pending.set(id, { resolve: resolvePromise as (v: unknown) => void, reject })
      this.proc.stdin.write(`${JSON.stringify({ ...cmd, id })}\n`)
      setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`${this.options.name}: '${cmd.cmd}' komutu 60sn içinde yanıtlanmadı`))
      }, 60000).unref()
    })
  }

  /** Karşı eşi keşif listesinde görene kadar bekler (gerçek UDP yayını üzerinden). */
  discover(other: Peer, timeoutMs = 20000): Promise<{ identityId: string; host: string; controlPort: number }> {
    return this.send({ cmd: 'waitForDevice', identityId: other.identityId, timeoutMs })
  }

  async waitFor(predicate: () => boolean, timeoutMs: number, what: string): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (predicate()) return
      await new Promise((r) => setTimeout(r, 50))
    }
    throw new Error(`${this.options.name}: zaman aşımı beklerken -> ${what}\n${this.formatDiagnostics(40)}`)
  }

  /** Bir aktarım özeti gelene kadar bekler. */
  async waitForCompletion(timeoutMs: number): Promise<Summary> {
    const before = this.completions.length
    await this.waitFor(() => this.completions.length > before || this.fatals.length > 0, timeoutMs, 'aktarım tamamlanması')
    if (this.completions.length <= before) throw new Error(`${this.options.name}: ölümcül hata:\n${JSON.stringify(this.fatals, null, 2)}`)
    return this.completions[this.completions.length - 1].summary
  }

  /** Belirli bir olay adına sahip log kayıtları — testlerin doğrulayabileceği tel-seviyesi kanıt. */
  logsFor(event: string | RegExp): LogRecord[] {
    const match = typeof event === 'string' ? (e: string) => e === event : (e: string) => event.test(e)
    return this.logs.filter((r) => match(r.event))
  }

  /** Koşucu sürecinin gördüğü en yüksek RSS (MB) — tamponlamanın sınırlı kaldığının kanıtı. */
  maxRssMB(): number {
    return this.logs.reduce((max, r) => {
      const v = r.event === 'mem' ? Number(r.data?.rssMB ?? 0) : Number(r.data?.rssMB ?? 0)
      return v > max ? v : max
    }, 0)
  }

  /** Aktarım hızının doruk noktası (MB/s) — send.file.end kayıtlarından. */
  peakMbps(): number {
    return this.logs.reduce((max, r) => {
      const v = Number(r.data?.mbps ?? 0)
      return v > max ? v : max
    }, 0)
  }

  errorLogs(): LogRecord[] {
    return this.logs.filter((r) => r.level === 'error')
  }

  /** Başarısızlık raporu: son N kayıt + tüm hata kayıtları, okunur biçimde. */
  formatDiagnostics(tail = 60): string {
    const errors = this.errorLogs()
    const lines: string[] = [`--- ${this.options.name} (${this.options.stack}/${this.options.platform ?? '-'}) teşhis ---`]
    if (this.stderr.length > 0) lines.push(`STDERR (${this.stderr.length}):`, ...this.stderr.slice(-10).map((l) => `  ${l}`))
    if (this.fatals.length > 0) lines.push(`ÖLÜMCÜL:\n${this.fatals.map((f) => `  ${f.message}${f.stack ? `\n${f.stack}` : ''}`).join('\n')}`)
    if (errors.length > 0) lines.push(`HATA KAYITLARI (${errors.length}):`, ...errors.map((r) => `  ${formatPretty(r)}`))
    // Bellek örnekleyicisi saniyede bir yazıyor; teşhis kuyruğunu boğmasın.
    const meaningful = this.logs.filter((r) => !(r.scope === 'runner' && r.event === 'mem'))
    lines.push(`SON ${tail} KAYIT:`, ...meaningful.slice(-tail).map((r) => `  ${formatPretty(r)}`))
    const lastMem = this.logs.filter((r) => r.event === 'mem').at(-1)
    if (lastMem) lines.push(`SON BELLEK: ${JSON.stringify(lastMem.data)} (tepe RSS ${this.maxRssMB()}MB)`)
    return lines.join('\n')
  }

  /** Tam log akışını JSONL olarak diske yazar (CI eserleri için). */
  writeLogFile(dir: string): string {
    mkdirSync(dir, { recursive: true })
    const file = join(dir, `${this.options.name}.jsonl`)
    writeFileSync(file, `${this.logs.map((r) => JSON.stringify(r)).join('\n')}\n`)
    return file
  }

  async stop(): Promise<void> {
    try {
      await this.send({ cmd: 'shutdown' })
    } catch {
      // koşucu zaten ölmüş olabilir
    }
    await new Promise<void>((r) => {
      if (this.proc.exitCode !== null) return r()
      this.proc.once('exit', () => r())
      setTimeout(() => {
        this.proc.kill('SIGKILL')
        r()
      }, 3000).unref()
    })
  }

  cleanup(): void {
    rmSync(this.options.workDir, { recursive: true, force: true })
  }
}
