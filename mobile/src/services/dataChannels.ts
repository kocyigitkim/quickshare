// Mirrors ../../../electron/dataChannels.ts, on top of react-native-tcp-socket
// instead of Node's net module. Same 4-parallel-channel round-robin design,
// same backpressure-aware write() (react-native-tcp-socket's write() also
// returns false + emits 'drain' when the kernel send buffer is full).

import TcpSocket from 'react-native-tcp-socket'
import type Socket from 'react-native-tcp-socket/lib/types/Socket'
import type Server from 'react-native-tcp-socket/lib/types/Server'
import { Buffer } from 'buffer'
import { TRANSFER_CONSTANTS } from '../shared/types'
import { log, humanBytes, type Logger } from '../shared/logger'
import { FrameDecoder, MAX_DATA_FRAME_BYTES, type Frame } from './protocol'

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
 * Veri kanalı portlarını bildirmeyen (eski) eşler için geriye dönük varsayılan.
 * ../../../electron/dataChannels.ts aynası.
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
  private nextIndex = 0
  private frameHandler: ((frame: Frame) => void | Promise<void>) | null = null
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
  readonly channelBytes: number[] = new Array(TRANSFER_CONSTANTS.dataChannelCount).fill(0)

  constructor(sid?: string) {
    this.log = log('channels', sid)
  }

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
              const socket = TcpSocket.createConnection({ port, host }, () => {
                this.log.debug('connect.ok', { host, port })
                resolve()
              })
              socket.once('error', (err: unknown) => {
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
   * Portlar işletim sistemi tarafından atanır (port 0) ve gerçek portlar
   * döndürülür; çağıran bunları 'paired' ack'i ile göndericiye bildirir.
   * Sabit port kullanmak aynı anda iki eşten gelen aktarımda ikincisini
   * EADDRINUSE ile düşürüyordu.
   */
  async acceptAll(): Promise<number[]> {
    const done = this.log.timer('acceptAll')
    try {
      const ports = await Promise.all(
        Array.from(
          { length: TRANSFER_CONSTANTS.dataChannelCount },
          () =>
            new Promise<number>((resolve, reject) => {
              const server = TcpSocket.createServer((socket) => {
                this.log.debug('accept.ok')
                this.trackSocket(socket)
                server.close()
              })
              this.servers.push(server) // closed in closeAll too — the sender may never dial (rejected/crashed pairing)
              server.once('error', (err: unknown) => {
                // iOS'ta arka plana atılmış uygulama / Android'de izin sorunu
                // burada EACCES olarak görünür.
                this.log.error('listen.failed', err)
                reject(err)
              })
              server.on('error', () => {}) // an unhandled 'error' event throws and crashes the app
              server.listen({ port: 0 }, () => {
                const address = server.address() as { port?: number } | null
                const port = address?.port ?? 0
                this.log.debug('listen.ok', { port })
                if (port === 0) reject(new Error('İşletim sistemi veri kanalı portu atamadı'))
                else resolve(port)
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

  setFrameHandler(handler: (frame: Frame) => void | Promise<void>): void {
    this.frameHandler = handler
    if (this.backlog.length > 0) {
      this.log.debug('backlog.flush', { frames: this.backlog.length })
      const queued = this.backlog
      this.backlog = []
      void (async () => {
        for (const frame of queued) await handler(frame)
      })()
    }
  }

  write(buffer: Buffer): Promise<void> {
    const index = this.pickLiveChannel()
    if (index < 0) {
      // Kapanmış bir soket 'drain'/'close' olaylarını bir daha yaymaz;
      // beklemek gönderim döngüsünü sonsuza kadar askıda bırakır.
      const err = new Error('Veri kanalı yok (bağlantı kapanmış olabilir)')
      this.log.error('write.noChannels', err, { bytes: buffer.length, channels: this.sockets.length, closed: this.socketClosed.filter(Boolean).length })
      return Promise.reject(err)
    }
    this.channelBytes[index] += buffer.length
    this.writes += 1
    const socket = this.sockets[index]
    const hasRoom = socket.write(buffer)
    if (hasRoom) {
      // Mikro-görev (Promise.resolve) event loop'un I/O aşamasını çalıştırmaz;
      // bir tur bırakmazsak kopan bağlantı ancak dosya bittikten sonra fark
      // edilir ve JS thread'i bloke olduğu için arayüz de donar.
      return new Promise<void>((resolve) => setImmediate(resolve))
    }
    if (this.socketClosed[index]) {
      const err = new Error(`Veri kanalı ${index} yazma sırasında kapandı`)
      this.log.error('write.channelClosed', err, { channel: index, bytes: buffer.length })
      return Promise.reject(err)
    }
    this.backpressureWaits += 1
    const waitStart = Date.now()
    return new Promise((resolve) => {
      // a closed socket never drains — resolve on close too so a cancelled/failed send can't hang here
      const done = (reason: string) => () => {
        socket.off('drain', onDrain)
        socket.off('close', onClose)
        const waited = Date.now() - waitStart
        this.backpressureMs += waited
        // Mobilde uzun drain beklemesi = radyo/CPU kısıtı; yavaşlığın
        // sebebini ayırt etmek için eşik üstü beklemeler loglanır.
        if (waited > 2000) this.log.debug('write.unblocked', { channel: index, reason, waitedMs: waited })
        resolve()
      }
      const onDrain = done('drain')
      const onClose = done('close')
      socket.once('drain', onDrain)
      socket.once('close', onClose)
    })
  }

  closeAll(): void {
    this.closed = true
    this.log.info('closeAll', { ...this.stats(), total: humanBytes(this.channelBytes.reduce((a, b) => a + b, 0)) })
    this.servers.forEach((s) => s.close())
    this.servers = []
    this.sockets.forEach((s) => s.end())
    this.sockets = []
    this.socketClosed = []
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
      if (!this.socketClosed[index]) return index
    }
    return -1
  }

  private trackSocket(socket: Socket, port = 0): void {
    const index = this.sockets.length
    // Veri kanalından yalnızca chunk gelir; sınır dar tutulur.
    const decoder = new FrameDecoder(MAX_DATA_FRAME_BYTES)
    this.socketClosed[index] = false
    socket.on('data', (chunk: unknown) => {
      if (this.isClosed) return
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'base64') : Buffer.from(chunk as Uint8Array)
      this.channelBytes[index] += buf.length
      const frames: Frame[] = []
      try {
        decoder.push(buf, (f) => frames.push(f))
      } catch (err) {
        // Bozuk/kötü niyetli çerçeve: bu kanaldan gelen akış güvenilmez.
        this.log.error('decode.failed', err, { channel: index, port, chunkBytes: buf.length, channelBytes: this.channelBytes[index] })
        socket.destroy()
        return
      }
      if (frames.length === 0) return
      if (!this.frameHandler) {
        this.backlog.push(...frames)
        return
      }
      // receiver-side flow control: stop native reads while this channel's
      // decoded frames are being written to disk, else a fast sender floods
      // the JS thread with unbounded 'data' events and the UI/event loop stall
      socket.pause()
      void (async () => {
        for (const frame of frames) await this.frameHandler!(frame)
      })()
        .catch((err) => this.log.error('frame.handlerFailed', err, { channel: index, port }))
        .then(() => socket.resume())
    })
    socket.on('error', (err: unknown) => {
      this.socketErrors += 1
      this.lastSocketError = err
      this.log.error('socket.error', err, { channel: index, port })
    }) // ECONNRESET on Wi-Fi drop etc. — unhandled 'error' throws and crashes the app
    socket.on('close', () => {
      this.socketClosed[index] = true
      this.socketCloses += 1
      this.log.debug('socket.close', { channel: index, port, bytes: this.channelBytes[index] })
    })
    this.sockets.push(socket)
  }

}
