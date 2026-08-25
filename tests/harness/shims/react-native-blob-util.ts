// react-native-blob-util'in fs yüzeyinin Node karşılığı.
// Gerçek kütüphanenin davranışını (özellikle base64 writeStream ve slice)
// birebir taklit eder; mobil aktarım kodu bu semantiğe bağlıdır.
//
// Dizinler QS_DOC_DIR / QS_CACHE_DIR ile cihaz başına ayrılır.

import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  appendFileSync,
  statSync,
  unlinkSync,
  renameSync,
  copyFileSync,
  createReadStream,
  createWriteStream,
  openSync,
  readSync,
  closeSync,
  type WriteStream,
} from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname } from 'node:path'

const DocumentDir = process.env.QS_DOC_DIR ?? '/tmp/qs-docs'
const CacheDir = process.env.QS_CACHE_DIR ?? '/tmp/qs-cache'
mkdirSync(DocumentDir, { recursive: true })
mkdirSync(CacheDir, { recursive: true })

type Encoding = 'utf8' | 'base64' | 'ascii'

/** RNFetchBlob.fs.writeStream'in base64 modundaki karşılığı. */
class Base64WriteStream {
  private stream: WriteStream
  private closed = false
  /** Tek kalıcı hata dinleyicisi: her write'ta yenisini eklemek 1 GB'lık
   *  akışta binlerce dinleyici biriktirip MaxListenersExceededWarning üretir. */
  private failure: Error | null = null

  constructor(path: string, append: boolean) {
    mkdirSync(dirname(path), { recursive: true })
    this.stream = createWriteStream(path, { flags: append ? 'a' : 'w' })
    this.stream.on('error', (err) => {
      this.failure = err
    })
  }

  write(data: string): Promise<void> {
    if (this.failure) return Promise.reject(this.failure)
    if (this.closed) return Promise.reject(new Error('stream closed'))
    const buf = Buffer.from(data, 'base64')
    if (this.stream.write(buf)) return this.failure ? Promise.reject(this.failure) : Promise.resolve()
    return new Promise((resolve, reject) => {
      const onDrain = () => {
        this.stream.off('close', onClose)
        if (this.failure) reject(this.failure)
        else resolve()
      }
      const onClose = () => {
        this.stream.off('drain', onDrain)
        reject(this.failure ?? new Error('stream closed while writing'))
      }
      this.stream.once('drain', onDrain)
      this.stream.once('close', onClose)
    })
  }

  close(): Promise<void> {
    if (this.closed) return Promise.resolve()
    this.closed = true
    return new Promise((resolve) => this.stream.end(resolve))
  }
}

const fs = {
  dirs: { DocumentDir, CacheDir, DownloadDir: DocumentDir, MainBundleDir: DocumentDir },

  async exists(path: string): Promise<boolean> {
    return existsSync(path)
  },

  async mkdir(path: string): Promise<void> {
    mkdirSync(path, { recursive: true })
  },

  async stat(path: string): Promise<{ size: number; lastModified: number; type: 'file' | 'directory'; path: string; filename: string }> {
    const st = statSync(path)
    return {
      size: st.size,
      lastModified: Math.floor(st.mtimeMs),
      type: st.isDirectory() ? 'directory' : 'file',
      path,
      filename: path.slice(path.lastIndexOf('/') + 1),
    }
  },

  async readFile(path: string, encoding: Encoding = 'utf8'): Promise<string> {
    const buf = readFileSync(path)
    return encoding === 'base64' ? buf.toString('base64') : buf.toString('utf8')
  },

  async writeFile(path: string, data: string, encoding: Encoding = 'utf8'): Promise<void> {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, encoding === 'base64' ? Buffer.from(data, 'base64') : Buffer.from(data, 'utf8'))
  },

  async appendFile(path: string, data: string, encoding: Encoding = 'utf8'): Promise<void> {
    mkdirSync(dirname(path), { recursive: true })
    appendFileSync(path, encoding === 'base64' ? Buffer.from(data, 'base64') : Buffer.from(data, 'utf8'))
  },

  async unlink(path: string): Promise<void> {
    unlinkSync(path)
  },

  /** Native mv: aynı birim içinde yeniden adlandırma, farklı birimde kopyala+sil. */
  async mv(from: string, to: string): Promise<boolean> {
    mkdirSync(dirname(to), { recursive: true })
    try {
      renameSync(from, to)
    } catch {
      copyFileSync(from, to)
      unlinkSync(from)
    }
    return true
  },

  async cp(from: string, to: string): Promise<boolean> {
    mkdirSync(dirname(to), { recursive: true })
    copyFileSync(from, to)
    return true
  },

  async writeStream(path: string, encoding: Encoding, append: boolean): Promise<Base64WriteStream> {
    if (encoding !== 'base64') throw new Error(`shim yalnızca base64 writeStream destekler (istenen: ${encoding})`)
    return new Base64WriteStream(path, append)
  },

  /** Native slice: [start, end) aralığını hedef dosyaya kopyalar. */
  async slice(src: string, dest: string, start: number, end: number): Promise<void> {
    mkdirSync(dirname(dest), { recursive: true })
    const length = end - start
    const fd = openSync(src, 'r')
    try {
      const buf = Buffer.alloc(length)
      const n = readSync(fd, buf, 0, length, start)
      writeFileSync(dest, buf.subarray(0, n))
    } finally {
      closeSync(fd)
    }
  },

  /** Native hash: GB'lık dosyada bile bellek sabit kalmalı — akışkan hesap. */
  async hash(path: string, algorithm: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const h = createHash(algorithm)
      const rs = createReadStream(path, { highWaterMark: 4 * 1024 * 1024 })
      rs.on('data', (c) => h.update(c))
      rs.on('error', reject)
      rs.on('end', () => resolve(h.digest('hex')))
    })
  },
}

export default { fs }
