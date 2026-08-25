// Masaüstü ve mobil, protokolün İKİ AYRI KOPYASINI çalıştırır:
//   shared/types.ts        ↔ mobile/src/shared/types.ts
//   shared/logger.ts       ↔ mobile/src/shared/logger.ts
//   electron/protocol.ts   ↔ mobile/src/services/protocol.ts
//
// Bunlar elle senkron tutuluyor. Biri değişip diğeri değişmezse iki uç
// birbirini sessizce yanlış çözer — e2e testleri yalnızca alıştırdıkları
// yolları yakalar. Bu dosya ayrışmayı doğrudan yasaklar.

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { TRANSFER_CONSTANTS as DESKTOP_CONSTANTS, MessageType as DesktopMessageType, ConflictPolicy as DesktopConflict, ItemKind as DesktopItemKind } from '../shared/types.js'
import { TRANSFER_CONSTANTS as MOBILE_CONSTANTS, MessageType as MobileMessageType, ConflictPolicy as MobileConflict, ItemKind as MobileItemKind } from '../mobile/src/shared/types'

import { encodeFrame as desktopEncodeFrame, encodeJsonFrame as desktopEncodeJson, encodeDataChunk as desktopEncodeChunk, decodeDataChunk as desktopDecodeChunk, FrameDecoder as DesktopDecoder, MAX_CONTROL_FRAME_BYTES as DESKTOP_MAX_CONTROL, MAX_DATA_FRAME_BYTES as DESKTOP_MAX_DATA } from '../electron/protocol.js'
import { encodeFrame as mobileEncodeFrame, encodeJsonFrame as mobileEncodeJson, encodeDataChunk as mobileEncodeChunk, decodeDataChunk as mobileDecodeChunk, FrameDecoder as MobileDecoder, MAX_CONTROL_FRAME_BYTES as MOBILE_MAX_CONTROL, MAX_DATA_FRAME_BYTES as MOBILE_MAX_DATA } from '../mobile/src/services/protocol'

const ROOT = resolve(fileURLToPath(import.meta.url), '../..')
const read = (rel: string): string => readFileSync(resolve(ROOT, rel), 'utf8')

/** Ayna dosyanın ilk satırı "mobil aynası" başlığıdır; gerisi birebir aynı olmalı. */
function stripMirrorHeader(text: string): string {
  return text.startsWith('// mobile aynası') ? text.slice(text.indexOf('\n') + 1) : text
}

describe('paylaşılan kaynak aynaları', () => {
  it('logger.ts iki tarafta birebir aynı', () => {
    const desktop = read('shared/logger.ts')
    const mobile = stripMirrorHeader(read('mobile/src/shared/logger.ts'))
    expect(
      mobile,
      'shared/logger.ts ile mobile/src/shared/logger.ts ayrışmış.\n' +
        'Düzeltmek için:\n' +
        '  { echo "// mobile aynası: ../../../shared/logger.ts ile birebir aynı tutulmalı (shared/types.ts ile aynı desen)."; cat shared/logger.ts; } > mobile/src/shared/logger.ts',
    ).toBe(desktop)
  })

  it('TRANSFER_CONSTANTS değerleri birebir aynı', () => {
    // Tel üzerindeki her şey buradan gelir: chunk boyutu, portlar, eşikler.
    expect(MOBILE_CONSTANTS, 'TRANSFER_CONSTANTS ayrışmış — iki uç farklı chunk/port kullanır').toEqual(DESKTOP_CONSTANTS)
  })

  it('MessageType sayısal değerleri birebir aynı', () => {
    // Bir numara kayarsa alıcı fileBegin yerine symlink okur.
    expect(MobileMessageType).toEqual(DesktopMessageType)
  })

  it('ConflictPolicy ve ItemKind değerleri birebir aynı', () => {
    expect(MobileConflict).toEqual(DesktopConflict)
    expect(MobileItemKind).toEqual(DesktopItemKind)
  })
})

describe('çerçeve (frame) tel uyumluluğu', () => {
  const payload = Buffer.from(JSON.stringify({ relativePath: 'klasör/ışık 🌍.bin', size: 4_294_967_297 }), 'utf8')

  it('masaüstünün ürettiği çerçeveyi mobil aynı şekilde üretir', () => {
    const a = desktopEncodeFrame(DesktopMessageType.fileBegin, payload)
    const b = mobileEncodeFrame(MobileMessageType.fileBegin, payload)
    expect(Buffer.compare(a, b), 'encodeFrame çıktıları farklı').toBe(0)
  })

  it('JSON çerçeveleri de bayt bazında aynı', () => {
    const obj = { relativePath: 'a/b.txt', checksum: 'deadbeef', resumeFrom: 8_589_934_592 }
    expect(Buffer.compare(desktopEncodeJson(DesktopMessageType.fileEnd, obj), mobileEncodeJson(MobileMessageType.fileEnd, obj))).toBe(0)
  })

  it('masaüstü çözücüsü mobil çerçevesini okur (ve tersi)', () => {
    const frames = [
      desktopEncodeFrame(DesktopMessageType.manifest, payload),
      mobileEncodeFrame(MobileMessageType.complete, Buffer.alloc(0)),
      desktopEncodeFrame(DesktopMessageType.error, Buffer.from('hata', 'utf8')),
    ]
    const stream = Buffer.concat(frames)

    for (const [label, Decoder] of [['masaüstü', DesktopDecoder], ['mobil', MobileDecoder]] as const) {
      const out: { type: number; len: number }[] = []
      const decoder = new Decoder()
      // Akışı düzensiz parçalara böl: TCP mesaj sınırı vermez.
      for (let i = 0; i < stream.length; i += 7) {
        decoder.push(stream.subarray(i, Math.min(i + 7, stream.length)) as never, (f) => out.push({ type: f.type, len: f.payload.length }))
      }
      expect(out, `${label} çözücüsü çerçeveleri kaçırdı`).toEqual([
        { type: DesktopMessageType.manifest, len: payload.length },
        { type: DesktopMessageType.complete, len: 0 },
        { type: DesktopMessageType.error, len: 4 },
      ])
    }
  })
})

describe('dataChunk tel uyumluluğu', () => {
  // 4 GB üstü offset: mobil taraf 64-bit alanı iki 32-bit yarım olarak
  // yazıyor (RN'in Buffer tipleri writeBigUInt64BE'yi yanlış tiplendiriyor).
  // Bu iki uygulamanın aynı baytları üretmesi zorunlu.
  const cases: { path: string; offset: number }[] = [
    { path: 'a.bin', offset: 0 },
    { path: 'derin/klasör/ışık 🌍.bin', offset: 4 * 1024 * 1024 },
    { path: 'büyük.bin', offset: 4 * 1024 * 1024 * 1024 + 1 }, // 32-bit taşma sınırı
    { path: 'çok-büyük.bin', offset: 21 * 1024 * 1024 * 1024 }, // 21 GB
  ]

  for (const { path, offset } of cases) {
    it(`offset ${offset} — iki taraf aynı baytları üretir ve karşılıklı çözer`, () => {
      const bytes = Buffer.from([1, 2, 3, 4, 5, 250, 251, 252])
      const desktopFrame = desktopEncodeChunk(path, offset, bytes)
      const mobileFrame = mobileEncodeChunk(path, offset, bytes)
      expect(Buffer.compare(desktopFrame, mobileFrame), 'encodeDataChunk çıktıları farklı').toBe(0)

      // Çerçeve başlığını (9 bayt) atlayıp yükü karşı tarafın çözücüsüne ver.
      const desktopPayload = desktopFrame.subarray(9)
      const mobilePayload = mobileFrame.subarray(9)

      const byMobile = mobileDecodeChunk(mobilePayload as never)
      const byDesktop = desktopDecodeChunk(desktopPayload)

      for (const [label, decoded] of [['mobil', byMobile], ['masaüstü', byDesktop]] as const) {
        expect(decoded.relativePath, `${label}: yol bozuldu`).toBe(path)
        expect(decoded.offset, `${label}: offset bozuldu`).toBe(offset)
        expect(Buffer.compare(Buffer.from(decoded.bytes), bytes), `${label}: veri bozuldu`).toBe(0)
      }
    })
  }
})

describe('çerçeve boyutu sınırı (kimlik doğrulamasız bellek tüketimine karşı)', () => {
  it('sınır değerleri iki tarafta aynı', () => {
    expect(MOBILE_MAX_CONTROL).toBe(DESKTOP_MAX_CONTROL)
    expect(MOBILE_MAX_DATA).toBe(DESKTOP_MAX_DATA)
  })

  it('devasa uzunluk bildiren çerçeve iki tarafta da reddedilir', () => {
    // Saldırgan 9 bayt gönderip "bu çerçeve 2^64-1 bayt" diyor.
    const evil = Buffer.alloc(9)
    evil.writeUInt8(1, 0)
    evil.writeBigUInt64BE(0xffffffffffffffffn, 1)

    for (const [label, Decoder] of [['masaüstü', DesktopDecoder], ['mobil', MobileDecoder]] as const) {
      const decoder = new Decoder()
      expect(
        () => decoder.push(evil as never, () => {}),
        `${label} çözücüsü sınırsız uzunluğu kabul etti — uzaktan bellek tüketimi mümkün`,
      ).toThrow(/sınırı aştı/)
    }
  })

  it('sınırın hemen altındaki uzunluk kabul edilir (yanlış pozitif yok)', () => {
    const head = Buffer.alloc(9)
    head.writeUInt8(1, 0)
    head.writeBigUInt64BE(BigInt(DESKTOP_MAX_CONTROL), 1)
    for (const [label, Decoder] of [['masaüstü', DesktopDecoder], ['mobil', MobileDecoder]] as const) {
      const decoder = new Decoder()
      // Yük gelmediği için çerçeve tamamlanmaz; önemli olan HATA ATMAMASI.
      expect(() => decoder.push(head as never, () => {}), `${label} meşru büyük çerçeveyi reddetti`).not.toThrow()
    }
  })

  it('veri kanalı sınırı chunk boyutunu kapsar ama sınırsız değildir', () => {
    expect(DESKTOP_MAX_DATA).toBeGreaterThan(DESKTOP_CONSTANTS.chunkSize)
    expect(DESKTOP_MAX_DATA).toBeLessThan(DESKTOP_MAX_CONTROL)
  })
})
