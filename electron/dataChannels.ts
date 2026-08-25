// Mirrors Swift Services/DataChannelPool.swift.
// Manages the 4 parallel TCP sockets used purely for file-byte transfer,
// separate from the control socket used for manifest/metadata frames.
// Chunks are self-addressed (path + offset), so any channel can carry any
// file's bytes and a simple round-robin is enough to balance load.
//
// acceptAll() opens listeners and buffers decoded frames until
// setFrameHandler() is called, so the receiver can pre-open its 4 ports
// (letting the sender dial in immediately once acknowledged) without
// racing to register the real handler in time.

import { createServer, createConnection, type Socket, type Server } from 'node:net'
import { TRANSFER_CONSTANTS } from '../shared/types.js'
import { log, humanBytes, type Logger } from '../shared/logger.js'
import { FrameDecoder, MAX_DATA_FRAME_BYTES, type Frame } from './protocol.js'

/** Kanal havuzunun teşhis sayaçları — hata anında "hangi kanal ne kadar taşıdı, kaç kez tıkandı". */
export interface ChannelStats {
  bytesPerChannel: number[]
  writes: number
  backpressureWaits: number
  backpressureMs: number
  socketErrors: number
  socketCloses: number
  connected: number
}

/**
 * Veri kanalı portlarını bildirmeyen (eski) eşler için geriye dönük varsayılan:
 * kontrol portu + 10..13. Yeni eşler gerçek portları 'paired' ack'inde gönderir.
 */
export function fallbackDataPorts(controlPort: number): number[] {
  const base = controlPort + TRANSFER_CONSTANTS.dataChannelBasePortOffset
  return Array.from({ length: TRANSFER_CONSTANTS.dataChannelCount }, (_, i) => base + i)
}

export class DataChannelPool {
  private sockets: Socket[] = []
  /** sockets ile paralel: bir kanal kapandığında true olur. */
  private socketClosed: boolean[] = []
  private servers: Server[] = []
  private decoders: FrameDecoder[] = []
  private nextIndex = 0
  private frameHandler: ((frame: Frame) => void) | null = null
  private backlog: Frame[] = []
  /** closeAll() çağrıldı: geç gelen soket verisi yok sayılır (sınırsız birikmesin). */
  private closed = false
  private log: Logger
  private writes = 0
  private backpressureWaits = 0
  private backpressureMs = 0
  private socketErrors = 0
  private socketCloses = 0
  private lastSocketError: unknown = null
  /** Raw bytes moved through each of the 4 sockets, in connection order — lets the UI show real parallelism. */
  readonly channelBytes: number[] = new Array(TRANSFER_CONSTANTS.dataChannelCount).fill(0)

  constructor(sid?: string) {
    this.log = log('channels', sid)
  }

  /** Korelasyon kimliğini eşleşme tamamlandıktan sonra bağlar. */
  bindSid(sid: string): void {
    this.log = this.log.withSid(sid)
  }

  stats(): ChannelStats {
    return {
      bytesPerChannel: [...this.channelBytes],
      writes: this.writes,
      backpressureWaits: this.backpressureWaits,
      backpressureMs: Math.round(this.backpressureMs),
      socketErrors: this.socketErrors,
      socketCloses: this.socketCloses,
      connected: this.sockets.length,
    }
  }

  /** Son soket hatası — üst katman "aktarım neden koptu" derken buna bakar. */
  lastError(): unknown {
    return this.lastSocketError
  }

  /** Alıcının 'paired' ack'inde bildirdiği veri kanalı portlarına bağlanır. */
  async connectAll(host: string, ports: number[]): Promise<void> {
    const done = this.log.timer('connectAll', { host, ports })
    try {
      await Promise.all(
        ports.map(
          (port) =>
            new Promise<void>((resolve, reject) => {
              const socket = createConnection({ host, port }, () => {
                this.log.debug('connect.ok', { host, port, localPort: socket.localPort })
                resolve()
              })
              socket.once('error', (err) => {
                this.log.error('connect.failed', err, { host, port })
                reject(err)
              })
              this.trackSocket(socket, port)
            }),
        ),
      )
      done({ sockets: this.sockets.length })
    } catch (err) {
      done({ host, ports }, err)
      throw err
    }
  }

  /**
   * Receiver side: opens 4 listener ports and resolves once they're bound
   * (NOT once clients connect — the sender only dials in after being told
   * pairing succeeded, so waiting for connections here would deadlock).
   *
   * Portlar İŞLETİM SİSTEMİ tarafından atanır (port 0) ve atanan gerçek
   * portlar döndürülür; çağıran bunları 'paired' ack'i ile göndericiye
   * bildirir. Sabit port kullanmak, aynı anda iki eşten gelen aktarımda
   * ikincisini deterministik olarak EADDRINUSE ile düşürüyordu.
   */
  async acceptAll(): Promise<number[]> {
    const done = this.log.timer('acceptAll')
    try {
      const ports = await Promise.all(
        Array.from(
          { length: TRANSFER_CONSTANTS.dataChannelCount },
          () =>
            new Promise<number>((resolve, reject) => {
              const server: Server = createServer((socket) => {
                this.log.debug('accept.ok', { remote: socket.remoteAddress })
                this.trackSocket(socket, (server.address() as { port?: number } | null)?.port ?? 0)
                server.close()
              })
              this.servers.push(server)
              server.once('error', (err) => {
                this.log.error('listen.failed', err)
                reject(err)
              })
              server.listen(0, () => {
                const port = (server.address() as { port: number }).port
                this.log.debug('listen.ok', { port })
                resolve(port)
              })
            }),
        ),
      )
      done({ listeners: this.servers.length, ports })
      return ports
    } catch (err) {
      done({}, err)
      throw err
    }
  }

  /** Havuz kapandıktan sonra gelen veri işlenmez — bellek sızıntısını önler. */
  private get isClosed(): boolean {
    return this.closed
  }

  setFrameHandler(handler: (frame: Frame) => void): void {
    this.frameHandler = handler
    if (this.backlog.length > 0) {
      this.log.debug('backlog.flush', { frames: this.backlog.length })
      this.backlog.forEach(handler)
      this.backlog = []
    }
  }

  /**
   * Resolves immediately if the kernel send buffer had room, or waits for
   * 'drain' if it didn't. Without this, writing a multi-GB file faster than
   * the network can flush queues unbounded memory in Node's internal write
   * buffer and eventually crashes with an allocation failure.
   */
  write(buffer: Uint8Array): Promise<void> {
    const index = this.pickLiveChannel()
    if (index < 0) {
      // Bütün kanallar kapanmış: yazmayı beklemek yerine hemen hata ver.
      // Aksi halde aşağıdaki 'drain'/'close' beklemesi asla çözülmez
      // (kapanmış bir soket bu olayları bir daha yaymaz) ve gönderim
      // döngüsü sessizce sonsuza kadar asılı kalır.
      const err = new Error('Veri kanalı yok (bağlantı kapanmış olabilir)')
      this.log.error('write.noChannels', err, { bytes: buffer.length, channels: this.sockets.length, closed: this.socketClosed.filter(Boolean).length })
      return Promise.reject(err)
    }
    this.channelBytes[index] += buffer.length
    this.writes += 1
    const socket = this.sockets[index]
    const hasRoom = socket.write(buffer)
    if (hasRoom) {
      // Mikro-görev (Promise.resolve) event loop'un I/O aşamasını çalıştırmaz.
      // Sırt basıncı oluşmayan hızlı bir bağlantıda gönderim döngüsü hiç geri
      // dönmez ve kopan kontrol soketi / gelen iptal çerçevesi ancak dosya
      // bittikten sonra görülür. Mobil taraf da aynısını yapar.
      return new Promise<void>((resolve) => setImmediate(resolve))
    }
    if (this.socketClosed[index] || socket.destroyed || socket.writableEnded) {
      const err = new Error(`Veri kanalı ${index} yazma sırasında kapandı`)
      this.log.error('write.channelClosed', err, { channel: index, bytes: buffer.length })
      return Promise.reject(err)
    }
    this.backpressureWaits += 1
    const waitStart = Date.now()
    this.log.trace('write.backpressure', { channel: index, bytes: buffer.length, queued: socket.writableLength })
    return new Promise((resolve) => {
      // A closed/errored socket never drains — settle then too so a cancelled
      // or failed send can't park here forever (the next write fails through
      // the normal error paths).
      const done = (reason: string) => {
        socket.off('drain', onDrain)
        socket.off('close', onClose)
        socket.off('error', onError)
        const waited = Date.now() - waitStart
        this.backpressureMs += waited
        if (reason !== 'drain' || waited > 2000) {
          this.log.debug('write.unblocked', { channel: index, reason, waitedMs: waited })
        }
        resolve()
      }
      const onDrain = () => done('drain')
      const onClose = () => done('close')
      const onError = () => done('error')
      socket.once('drain', onDrain)
      socket.once('close', onClose)
      socket.once('error', onError)
    })
  }

  /** Uses end() (graceful FIN, flushes pending writes) — destroy() would drop any data still queued in the kernel send buffer. */
  closeAll(): void {
    this.closed = true
    const stats = this.stats()
    this.log.info('closeAll', {
      ...stats,
      total: humanBytes(this.channelBytes.reduce((a, b) => a + b, 0)),
      listenersOpen: this.servers.length,
    })
    this.sockets.forEach((s) => s.end())
    // Close any listener the sender never dialed into — a leaked listener
    // would EADDRINUSE the next session's acceptAll on the same fixed ports.
    this.servers.forEach((s) => s.close())
    this.sockets = []
    this.socketClosed = []
    this.servers = []
    this.decoders = []
    this.frameHandler = null
    this.backlog = []
  }

  /** Kapanmamış kanallar arasında sıra ile döner; hiç canlı kanal yoksa -1. */
  private pickLiveChannel(): number {
    const n = this.sockets.length
    if (n === 0) return -1
    for (let attempt = 0; attempt < n; attempt++) {
      const index = this.nextIndex
      this.nextIndex = (this.nextIndex + 1) % n
      const socket = this.sockets[index]
      if (!this.socketClosed[index] && !socket.destroyed && !socket.writableEnded) return index
    }
    return -1
  }

  private trackSocket(socket: Socket, port: number): void {
    const index = this.sockets.length
    // Veri kanalından yalnızca chunk gelir; kontrol soketinden çok daha dar
    // bir sınır uygulanır (manifest gibi büyük çerçeveler buraya gelmez).
    const decoder = new FrameDecoder(MAX_DATA_FRAME_BYTES)
    this.socketClosed[index] = false
    // Without a handler an ECONNRESET here crashes the process; the failure
    // itself surfaces via the control socket closing / the missing-file check.
    socket.on('error', (err) => {
      this.socketErrors += 1
      this.lastSocketError = err
      this.log.error('socket.error', err, { channel: index, port })
    })
    socket.on('close', (hadError) => {
      this.socketClosed[index] = true
      this.socketCloses += 1
      this.log.debug('socket.close', { channel: index, port, hadError, bytes: this.channelBytes[index] })
    })
    socket.on('data', (chunk) => {
      if (this.isClosed) return
      this.channelBytes[index] += chunk.length
      try {
        decoder.push(chunk, (f) => this.dispatch(f))
      } catch (err) {
        // Bozuk çerçeve: hangi kanalda, kaç byte sonra olduğu kritik teşhis bilgisi.
        // Bozuk/kötü niyetli çerçeve: bu kanaldan gelen akış artık güvenilmez,
        // soketi düşür. Aktarım normal hata yollarından sonlanır.
        this.log.error('decode.failed', err, { channel: index, port, chunkBytes: chunk.length, channelBytes: this.channelBytes[index] })
        socket.destroy()
      }
    })
    this.sockets.push(socket)
    this.decoders.push(decoder)
  }

  private dispatch(frame: Frame): void {
    if (this.frameHandler) this.frameHandler(frame)
    else this.backlog.push(frame)
  }

}
