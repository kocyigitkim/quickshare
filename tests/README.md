# QuickShare uçtan uca test paketi

## Ne test ediliyor

Her test **iki ayrı işletim sistemi süreci** başlatır ve bunların
gerçek UDP yayını ile birbirini bulmasını, gerçek TCP kontrol soketi
üzerinden eşleşmesini, gerçek 4 paralel TCP veri kanalı üzerinden bayt
akıtmasını sağlar. Hiçbir soket, dosya sistemi veya protokol katmanı
taklit edilmez.

| Yığın | Çalışan kod | Nasıl |
|-------|-------------|-------|
| Masaüstü | `electron/*` (üretim) | Electron penceresi olmadan, `main.ts` ile aynı servisler |
| iOS / Android | `mobile/src/services/*` (üretim) | React Native **native modülleri** `tests/harness/shims` altındaki Node karşılıklarıyla değiştirilmiş halde |

### Kapsamın sınırı (dürüstçe)

Mobil yığın gerçek RN JS kodudur ve tel uyumluluğunu (framing, chunk
sıralaması, 64-bit offset, checksum, geri basınç, yeniden sıralama tamponu)
gerçek soketler üzerinde doğrular. Cihaz çalışma zamanına özgü davranışlar
— Hermes bellek tavanı, iOS arka plan askıya alma, Android depolama
izinleri, gerçek radyo, native `slice`/`writeStream` performansı —
bu paketle **ölçülemez**. Bunlar `tests/device/checklist.md` içindeki
gerçek cihaz koşusuyla kapsanır.

## Çalıştırma

```bash
npm test                    # tüm paket (ayrışma koruyucusu dahil)
npm run test:e2e            # yalnızca uçtan uca (büyük dosyalar 1 GB varsayılanıyla)
npm run test:e2e:matrix     # yalnızca cihaz matrisi
npm run test:e2e:failures   # yalnızca hata modları
npm run test:e2e:stress     # 100 tur × 10 dosya × 6 yön bağlantı stresi
npm run test:e2e:resume     # kaldığı yerden devam
npm run test:e2e:large      # 1 GB
QS_LARGE_GB=5 npm run test:e2e:large   # 5 GB
npm run test:e2e:huge       # 2 GB + 1 ve 4 GB + 1 sınır testleri de dahil
npm run test:e2e:mega       # 5 × 4 GB = 20 GB tek oturumda
QS_STRESS_ROUNDS=500 npm run test:e2e:stress   # daha uzun bağlantı stresi
```

Disk yetersizse büyük dosya testleri kendini **atlar** (yanlış kırmızı üretmez).

## Paketler

| Dosya | Kapsam |
|-------|--------|
| `e2e/matrix.test.ts` | 7 yön: masaüstü↔masaüstü, masaüstü↔iOS, masaüstü↔Android, iOS↔Android. Keşif, kod eşleşmesi, çoklu kanal kullanımı, checksum. |
| `e2e/content.test.ts` | 0 byte / 1 byte / 64 KB eşiği / 4 MB chunk sınırları, Türkçe+emoji isimler, 2000 küçük dosya, çakışma politikası, yol traversal, symlink. |
| `e2e/large-files.test.ts` | 1 GB tek dosya (üç yönde), 4×512 MB eşzamanlı, 2 GB+1 ve 4 GB+1 (64-bit sınırları). Bellek tavanı ve hız ölçümü. |
| `e2e/failures.test.ts` | Veri kanalı kopması, kontrol soketi kopması, iptal, eşleşme reddi, geçersiz token, yarım dosya bırakmama. |
| `e2e/pairing.test.ts` | Manuel kod → token ile otomatik yeniden bağlanma, kod eşitliği, arka arkaya 5 oturumda port sızıntısı yok. |
| `e2e/connection-stress.test.ts` | 6 yönde **100 tur × 10 dosya** bağlan/aktar/kapan. Port ve soket sızıntısı, oturum durum zincirinin nizamiliği, tur süresinin bozulmaması, bellek sabitliği. |
| `parity.test.ts` | **Ayrışma koruyucusu.** Masaüstü ve mobil protokolün iki ayrı kopyasını çalıştırır (`shared/` ↔ `mobile/src/shared/`, `electron/protocol.ts` ↔ `mobile/src/services/protocol.ts`). Sabitlerin, mesaj numaralarının ve çerçeve/chunk kodlamasının bayt bazında aynı kaldığını doğrular — 21 GB'a kadar offset dahil. Biri değişip diğeri değişmezse test kırılır. |
| `e2e/resume.test.ts` | Kopan aktarımın oturum kimliğiyle kaldığı yerden sürmesi; tamamlanmış dosyaların tekrar gönderilmemesi; iptalin sürdürülebilir sayılmaması. Ayrıntı: `docs/RESUME.md`. |

## Bellek tavanı nasıl zorlanıyor

Eş süreçleri `--max-old-space-size=512` ile başlatılır ve saniyede bir RSS
örneklenir. Geri basınç bozulursa (örneğin bir GB'lık dosya belleğe
tamponlanırsa) süreç OOM ile ölür ya da RSS iddiası (`< 600 MB`) kırılır.

## Bir test başarısız olduğunda

Hata mesajı, ilgili eşin **yapılandırılmış log dökümünü** içerir:
son N kayıt + tüm `level: "error"` satırları + son bellek örneği.
Hata satırları `err.code` (ECONNREFUSED, EADDRINUSE, ENOSPC, ECONNRESET…),
`err.syscall`, `err.address`/`err.port` ve olay verisi (hangi dosya,
kaçıncı byte, o an hangi kanallar açıktı) taşır.

Tam JSONL akışını diske almak için testin içinde:

```ts
peer.writeLogFile('tests/.artifacts')
```
