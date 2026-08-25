// Binary framing over TCP. Mirrors the original Swift Protocol/Frame.swift.
// Wire format: [1 byte type][8 bytes BE payload length][payload]
// dataChunk payloads use a nested self-addressed framing so any of the
// parallel data channels can carry bytes for any file:
//   [2 bytes BE path length][utf8 path][8 bytes BE offset][raw bytes]

import { MessageType, TRANSFER_CONSTANTS } from '../shared/types.js'

const HEADER_LEN = 9 // 1 (type) + 8 (length)

/**
 * Bir çerçevenin taşıyabileceği en fazla bayt.
 *
 * Uzunluk alanı 64 bit ve eşleşmeden ÖNCE okunuyor: sınır koymazsak LAN'daki
 * herhangi bir makine 9 bayt gönderip "bu çerçeve 2^64 bayt" diyebilir, biz de
 * o kadar veriyi tek tamponda biriktirmeye çalışırız. Kimlik doğrulaması
 * gerektirmeyen bir bellek tüketme yolu olur.
 *
 * Varsayılan kontrol soketi içindir: en büyük meşru çerçeve manifesttir ve
 * çok büyük ağaçlarda onlarca MB olabilir. Veri kanalları çok daha dar bir
 * sınır kullanır (chunk boyutu + başlık payı).
 */
export const MAX_CONTROL_FRAME_BYTES = 64 * 1024 * 1024
export const MAX_DATA_FRAME_BYTES = TRANSFER_CONSTANTS.chunkSize + 1024 * 1024

/** Sınırı aşan ya da bozuk uzunluk alanı taşıyan çerçevede atılır. */
export class FrameTooLargeError extends Error {
  constructor(readonly declaredLength: number, readonly limit: number) {
    super(`Çerçeve boyutu sınırı aştı: ${declaredLength} bayt (üst sınır ${limit})`)
    this.name = 'FrameTooLargeError'
  }
}

export interface Frame {
  type: MessageType
  payload: Buffer
}

export function encodeFrame(type: MessageType, payload: Buffer): Buffer {
  const header = Buffer.alloc(HEADER_LEN)
  header.writeUInt8(type, 0)
  header.writeBigUInt64BE(BigInt(payload.length), 1)
  return Buffer.concat([header, payload])
}

export function encodeJsonFrame(type: MessageType, obj: unknown): Buffer {
  return encodeFrame(type, Buffer.from(JSON.stringify(obj), 'utf8'))
}

/**
 * Incrementally reassembles frames from a TCP byte stream. Feed it raw
 * socket chunks via push(); it emits complete Frames as they arrive,
 * since TCP gives no message boundaries on its own.
 */
export class FrameDecoder {
  private buffer: Buffer = Buffer.alloc(0)

  /** @param maxFrameBytes bu soketten gelebilecek en büyük meşru çerçeve. */
  constructor(private readonly maxFrameBytes: number = MAX_CONTROL_FRAME_BYTES) {}

  push(chunk: Buffer, onFrame: (frame: Frame) => void): void {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk])

    while (true) {
      if (this.buffer.length < HEADER_LEN) return
      const type = this.buffer.readUInt8(0) as MessageType
      const len = Number(this.buffer.readBigUInt64BE(1))
      // Uzunluk alanı doğrulanmadan tampon büyütülmez. Number() 2^53 üstünde
      // sessizce hassasiyet kaybettiği için üst sınır kontrolü ondan önce gelir.
      if (!Number.isSafeInteger(len) || len < 0 || len > this.maxFrameBytes) {
        throw new FrameTooLargeError(len, this.maxFrameBytes)
      }
      const total = HEADER_LEN + len
      if (this.buffer.length < total) return

      const payload = this.buffer.subarray(HEADER_LEN, total)
      this.buffer = this.buffer.subarray(total)
      onFrame({ type, payload: Buffer.from(payload) })
    }
  }
}

export function encodeDataChunk(relativePath: string, offset: number, bytes: Buffer): Buffer {
  const pathBuf = Buffer.from(relativePath, 'utf8')
  const header = Buffer.alloc(2 + pathBuf.length + 8)
  header.writeUInt16BE(pathBuf.length, 0)
  pathBuf.copy(header, 2)
  header.writeBigUInt64BE(BigInt(offset), 2 + pathBuf.length)
  return encodeFrame(MessageType.dataChunk, Buffer.concat([header, bytes]))
}

export interface DataChunk {
  relativePath: string
  offset: number
  bytes: Buffer
}

export function decodeDataChunk(payload: Buffer): DataChunk {
  const pathLen = payload.readUInt16BE(0)
  const relativePath = payload.toString('utf8', 2, 2 + pathLen)
  const offset = Number(payload.readBigUInt64BE(2 + pathLen))
  const bytes = payload.subarray(2 + pathLen + 8)
  return { relativePath, offset, bytes }
}
