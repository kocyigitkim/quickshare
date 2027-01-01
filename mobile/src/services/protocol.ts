// Mirrors ../../../electron/protocol.ts. Wire format:
//   [1 byte type][8 bytes BE payload length][payload]
// dataChunk payloads: [2 bytes BE path length][utf8 path][8 bytes BE offset][raw bytes]

import { Buffer } from 'buffer'
import { MessageType, TRANSFER_CONSTANTS } from '../shared/types'

const HEADER_LEN = 9

/**
 * Bir çerçevenin taşıyabileceği en fazla bayt (../../../electron/protocol.ts aynası).
 *
 * Uzunluk alanı 64 bit ve eşleşmeden ÖNCE okunuyor: sınır koymazsak LAN'daki
 * herhangi bir makine "bu çerçeve 2^64 bayt" deyip biz o kadar veriyi
 * biriktirmeye çalışırız. Hermes'in yığını küçük olduğu için mobilde
 * çökme masaüstünden çok daha hızlı gelir.
 */
export const MAX_CONTROL_FRAME_BYTES = 64 * 1024 * 1024
export const MAX_DATA_FRAME_BYTES = TRANSFER_CONSTANTS.chunkSize + 1024 * 1024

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

// react-native's bundled Buffer type defs mis-type writeBigUInt64BE/readBigUInt64BE
// (they exist and work fine at runtime — feross/buffer implements the real Node
// API — only the .d.ts is wrong), so 64-bit BE length/offset fields are hand-
// rolled as two 32-bit halves instead. Safe well beyond any realistic file size
// (loses precision only past 2^53 bytes, i.e. petabytes).
function writeUInt64BE(buf: Buffer, value: number, offset: number): void {
  buf.writeUInt32BE(Math.floor(value / 0x100000000), offset)
  buf.writeUInt32BE(value >>> 0, offset + 4)
}

function readUInt64BE(buf: Buffer, offset: number): number {
  const high = buf.readUInt32BE(offset)
  const low = buf.readUInt32BE(offset + 4)
  return high * 0x100000000 + low
}

export function encodeFrame(type: MessageType, payload: Buffer): Buffer {
  const header = Buffer.alloc(HEADER_LEN)
  header.writeUInt8(type, 0)
  writeUInt64BE(header, payload.length, 1)
  return Buffer.concat([header, payload])
}

export function encodeJsonFrame(type: MessageType, obj: unknown): Buffer {
  return encodeFrame(type, Buffer.from(JSON.stringify(obj), 'utf8'))
}

// feross/buffer on Hermes: subarray() returns a plain Uint8Array (no Buffer
// prototype), so toString/readUInt* silently misbehave — rewrap as a zero-copy view
function bufView(u: Uint8Array): Buffer {
  return Buffer.from(u.buffer as ArrayBuffer, u.byteOffset, u.byteLength)
}

export class FrameDecoder {
  // list-of-chunks instead of one growing Buffer: re-concatenating the whole
  // buffer on every small socket 'data' event is O(n²) over a 4MB frame and
  // starves the JS thread on big transfers
  private chunks: Buffer[] = []
  private buffered = 0

  /** @param maxFrameBytes bu soketten gelebilecek en büyük meşru çerçeve. */
  constructor(private readonly maxFrameBytes: number = MAX_CONTROL_FRAME_BYTES) {}

  push(chunk: Buffer, onFrame: (frame: Frame) => void): void {
    if (chunk.length > 0) {
      this.chunks.push(chunk)
      this.buffered += chunk.length
    }

    while (true) {
      if (this.buffered < HEADER_LEN) return
      const head = this.peek(HEADER_LEN)
      const type = head.readUInt8(0) as MessageType
      const len = readUInt64BE(head, 1)
      // Uzunluk doğrulanmadan tampon büyütülmez.
      if (!Number.isSafeInteger(len) || len < 0 || len > this.maxFrameBytes) {
        throw new FrameTooLargeError(len, this.maxFrameBytes)
      }
      const total = HEADER_LEN + len
      if (this.buffered < total) return

      const frame = this.take(total)
      onFrame({ type, payload: bufView(frame.subarray(HEADER_LEN)) })
    }
  }

  private peek(n: number): Buffer {
    if (this.chunks[0].length >= n) return this.chunks[0]
    const parts: Buffer[] = []
    let total = 0
    for (const c of this.chunks) {
      parts.push(c)
      total += c.length
      if (total >= n) break
    }
    return Buffer.concat(parts)
  }

  private take(n: number): Buffer {
    this.buffered -= n
    const first = this.chunks[0]
    if (first.length === n) {
      this.chunks.shift()
      return first
    }
    if (first.length > n) {
      this.chunks[0] = bufView(first.subarray(n))
      return bufView(first.subarray(0, n))
    }
    // spans multiple chunks — single allocation, single pass (no per-chunk shift:
    // Array#shift is O(len) and degrades to O(n²) on heavily fragmented input)
    const out = Buffer.allocUnsafe(n)
    let copied = 0
    let i = 0
    while (copied < n) {
      const c = this.chunks[i]
      const need = n - copied
      if (c.length <= need) {
        c.copy(out, copied)
        copied += c.length
        i += 1
      } else {
        c.copy(out, copied, 0, need)
        this.chunks[i] = bufView(c.subarray(need))
        copied += need
      }
    }
    this.chunks = this.chunks.slice(i)
    return out
  }
}

export function encodeDataChunk(relativePath: string, offset: number, bytes: Buffer): Buffer {
  const pathBuf = Buffer.from(relativePath, 'utf8')
  const header = Buffer.alloc(2 + pathBuf.length + 8)
  header.writeUInt16BE(pathBuf.length, 0)
  pathBuf.copy(header, 2)
  writeUInt64BE(header, offset, 2 + pathBuf.length)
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
  const offset = readUInt64BE(payload, 2 + pathLen)
  const bytes = Buffer.from(payload.subarray(2 + pathLen + 8))
  return { relativePath, offset, bytes }
}
