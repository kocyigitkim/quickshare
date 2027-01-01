// mobile aynası: ../../../shared/logger.ts ile birebir aynı tutulmalı (shared/types.ts ile aynı desen).
// Structured, correlation-id'li loglama katmanı.
//
// Tek amacı: bir aktarım başarısız olduğunda "nerede, neden" sorusunun
// cevabının log kaydında hazır durması. Bu yüzden her kayıt
//   { ts, level, scope, event, sid, data, err }
// şeklinde makine-okunur; err alanı Node soket hatalarının code/errno/
// syscall/address/port alanlarını ve tüm `cause` zincirini açar.
//
// Bu dosya bilerek platformdan bağımsızdır (node: import'u yok) — aynı
// içerik mobile/src/shared/logger.ts olarak React Native tarafında da
// kullanılır. Dosyaya yazma gibi platforma özgü işler "sink" olarak
// dışarıdan takılır (electron/logSink.ts, mobile/src/services/logSink.ts).

export type LogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error'

const LEVEL_ORDER: Record<LogLevel, number> = { trace: 10, debug: 20, info: 30, warn: 40, error: 50 }

export interface ErrorDetail {
  name: string
  message: string
  /** Node/RN soket hataları: ECONNRESET, EADDRINUSE, EPIPE, ETIMEDOUT ... */
  code?: string
  errno?: number
  syscall?: string
  address?: string
  port?: number
  stack?: string
  /** `cause` zinciri, en dıştan içe. */
  causes?: ErrorDetail[]
}

export interface LogRecord {
  ts: number
  level: LogLevel
  /** Alt sistem: 'pairing' | 'transfer' | 'channels' | 'discovery' | 'app' ... */
  scope: string
  /** Sabit, grep'lenebilir olay adı: 'file.begin', 'channel.write.backpressure' ... */
  event: string
  /** Korelasyon kimliği — bir oturumun (peer/transfer) tüm satırlarını birbirine bağlar. */
  sid?: string
  data?: Record<string, unknown>
  err?: ErrorDetail
}

export interface LogSink {
  write(record: LogRecord): void
  flush?(): void | Promise<void>
  close?(): void | Promise<void>
}

/** Hatanın tüm teşhis alanlarını (code/errno/syscall/adres) ve cause zincirini açar. */
export function describeError(input: unknown, depth = 0): ErrorDetail {
  if (depth > 5) return { name: 'Truncated', message: '<cause zinciri çok derin>' }
  if (input instanceof Error) {
    const e = input as Error & { code?: string; errno?: number; syscall?: string; address?: string; port?: number; cause?: unknown }
    const detail: ErrorDetail = { name: e.name, message: e.message }
    if (typeof e.code === 'string') detail.code = e.code
    if (typeof e.errno === 'number') detail.errno = e.errno
    if (typeof e.syscall === 'string') detail.syscall = e.syscall
    if (typeof e.address === 'string') detail.address = e.address
    if (typeof e.port === 'number') detail.port = e.port
    if (typeof e.stack === 'string') detail.stack = e.stack
    if (e.cause !== undefined && e.cause !== null) detail.causes = [describeError(e.cause, depth + 1)]
    return detail
  }
  if (typeof input === 'object' && input !== null) {
    const o = input as Record<string, unknown>
    const detail: ErrorDetail = {
      name: typeof o.name === 'string' ? o.name : 'NonError',
      message: typeof o.message === 'string' ? o.message : safeStringify(o),
    }
    if (typeof o.code === 'string') detail.code = o.code
    if (typeof o.errno === 'number') detail.errno = o.errno
    return detail
  }
  return { name: 'NonError', message: String(input) }
}

function safeStringify(value: unknown): string {
  try {
    const seen = new WeakSet<object>()
    return JSON.stringify(value, (_k, v) => {
      if (typeof v === 'bigint') return `${v}n`
      if (typeof v === 'object' && v !== null) {
        if (seen.has(v as object)) return '<circular>'
        seen.add(v as object)
      }
      return v
    }) ?? String(value)
  } catch {
    return String(value)
  }
}

/** Son N kaydı bellekte tutar; bir hata anında "hemen öncesinde ne oldu" dökümü için. */
export class RingBufferSink implements LogSink {
  private readonly records: LogRecord[] = []
  constructor(private readonly capacity = 2000) {}
  write(record: LogRecord): void {
    this.records.push(record)
    if (this.records.length > this.capacity) this.records.splice(0, this.records.length - this.capacity)
  }
  /** İsteğe bağlı olarak tek bir korelasyon kimliğine göre süzer. */
  snapshot(sid?: string): LogRecord[] {
    return sid ? this.records.filter((r) => r.sid === sid) : [...this.records]
  }
  clear(): void {
    this.records.length = 0
  }
}

export class ConsoleSink implements LogSink {
  constructor(private readonly pretty = true) {}
  write(record: LogRecord): void {
    const line = this.pretty ? formatPretty(record) : JSON.stringify(record)
    if (record.level === 'error') console.error(line)
    else if (record.level === 'warn') console.warn(line)
    else console.log(line)
  }
}

export function formatPretty(r: LogRecord): string {
  const t = new Date(r.ts).toISOString().slice(11, 23)
  const sid = r.sid ? ` [${r.sid}]` : ''
  const data = r.data && Object.keys(r.data).length > 0 ? ` ${safeStringify(r.data)}` : ''
  const err = r.err ? ` !! ${r.err.name}: ${r.err.message}${r.err.code ? ` (${r.err.code}${r.err.syscall ? ` @${r.err.syscall}` : ''})` : ''}` : ''
  return `${t} ${r.level.toUpperCase().padEnd(5)} ${r.scope}/${r.event}${sid}${data}${err}`
}

export function formatJsonLine(r: LogRecord): string {
  return safeStringify(r)
}

/** Bir alt sisteme (ve isteğe bağlı korelasyon kimliğine) bağlı logger. */
export class Logger {
  constructor(
    private readonly root: LogRoot,
    readonly scope: string,
    readonly sid?: string,
  ) {}

  /** Aynı alt sistemde, bir oturum kimliğine bağlı yeni bir logger döndürür. */
  child(scope: string, sid?: string): Logger {
    return new Logger(this.root, scope, sid ?? this.sid)
  }

  /** Sadece korelasyon kimliğini değiştirir (peer/transfer başlarken). */
  withSid(sid: string): Logger {
    return new Logger(this.root, this.scope, sid)
  }

  trace(event: string, data?: Record<string, unknown>): void {
    this.root.emit({ ts: this.root.now(), level: 'trace', scope: this.scope, event, sid: this.sid, data })
  }
  debug(event: string, data?: Record<string, unknown>): void {
    this.root.emit({ ts: this.root.now(), level: 'debug', scope: this.scope, event, sid: this.sid, data })
  }
  info(event: string, data?: Record<string, unknown>): void {
    this.root.emit({ ts: this.root.now(), level: 'info', scope: this.scope, event, sid: this.sid, data })
  }
  warn(event: string, data?: Record<string, unknown>, err?: unknown): void {
    this.root.emit({ ts: this.root.now(), level: 'warn', scope: this.scope, event, sid: this.sid, data, err: err === undefined ? undefined : describeError(err) })
  }
  error(event: string, err?: unknown, data?: Record<string, unknown>): void {
    this.root.emit({ ts: this.root.now(), level: 'error', scope: this.scope, event, sid: this.sid, data, err: err === undefined ? undefined : describeError(err) })
  }

  /** Süre ölçer: dönen fonksiyon çağrıldığında `${event}.done` (veya hata ile `${event}.failed`) yazar. */
  timer(event: string, data?: Record<string, unknown>): (extra?: Record<string, unknown>, err?: unknown) => number {
    const startedAt = this.root.now()
    this.debug(`${event}.start`, data)
    return (extra, err) => {
      const ms = this.root.now() - startedAt
      if (err !== undefined) this.error(`${event}.failed`, err, { ...data, ...extra, ms })
      else this.debug(`${event}.done`, { ...data, ...extra, ms })
      return ms
    }
  }
}

export class LogRoot {
  private sinks: LogSink[] = []
  private threshold = LEVEL_ORDER.info
  /** Test/oynatma için saati dışarıdan verilebilir kılar. */
  now: () => number = () => Date.now()

  setLevel(level: LogLevel): void {
    this.threshold = LEVEL_ORDER[level]
  }

  getLevel(): LogLevel {
    return (Object.keys(LEVEL_ORDER) as LogLevel[]).find((l) => LEVEL_ORDER[l] === this.threshold) ?? 'info'
  }

  addSink(sink: LogSink): () => void {
    this.sinks.push(sink)
    return () => {
      this.sinks = this.sinks.filter((s) => s !== sink)
    }
  }

  emit(record: LogRecord): void {
    if (LEVEL_ORDER[record.level] < this.threshold) return
    for (const sink of this.sinks) {
      try {
        sink.write(record)
      } catch {
        // Loglama hiçbir koşulda uygulamayı düşürmemeli.
      }
    }
  }

  logger(scope: string, sid?: string): Logger {
    return new Logger(this, scope, sid)
  }

  async flush(): Promise<void> {
    for (const sink of this.sinks) await sink.flush?.()
  }

  async close(): Promise<void> {
    for (const sink of this.sinks) await sink.close?.()
    this.sinks = []
  }
}

/** Süreç genelinde tek kök. */
export const logRoot = new LogRoot()
export const log = (scope: string, sid?: string): Logger => logRoot.logger(scope, sid)

/** Byte sayısını log satırlarında okunur kılar. */
export function humanBytes(n: number): string {
  if (!Number.isFinite(n)) return String(n)
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let v = n
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i += 1
  }
  return `${i === 0 ? v : v.toFixed(2)}${units[i]}`
}
