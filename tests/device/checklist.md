# Gerçek cihaz test senaryoları

Her senaryonun yanında **beklenen log olayları** vardır. Olay yoksa adım
geçmemiştir. Logları `tests/device/run-*.sh` ile canlı izleyin veya
`__qs.logs.dumpLogs()` ile dosyaya dökün.

Kısaltmalar: `M` = masaüstü, `T` = telefon (iOS veya Android).

---

## A. Keşif ve eşleşme

| # | Senaryo | Beklenen log olayları | Beklenen sonuç |
|---|---------|----------------------|----------------|
| A1 | T ve M aynı Wi-Fi'de açılır | `discovery/bound`, `discovery/announce.sent`, iki tarafta da `discovery/device.found` | Her iki listede karşı cihaz görünür (≤ 6 sn) |
| A2 | T → M ilk aktarım (güven yok) | `pairing/startTransfer.dial mode=manual`, M'de `pairing/manual.codeIssued`, T'de `pairing/manual.codeReceived` | İki ekranda **aynı** 6 haneli kod |
| A3 | Kod onaylanır | `pairing/confirm.local`, `pairing/confirm.remote`, `pairing/paired` | Aktarım başlar |
| A4 | İkinci aktarım | `startTransfer.dial mode=auto-reconnect`, kod ekranı **yok** | Doğrudan aktarım |
| A5 | M'de eş unutulur, T tekrar dener | M'de `pairing/auto.rejected {knownPeer:false, tokenMatches:false}` | T net hata görür, sessiz asılma yok |
| A6 | QR ile eşleşme | `discovery/device.seeded` | Yayın beklemeden bağlanır |
| A7 | Misafir Wi-Fi / AP isolation | `startTransfer.dial.failed` (`ETIMEDOUT`/`EHOSTUNREACH`) | Hata mesajı ağ sorununu işaret eder |
| A8 | M uygulaması kapalıyken T bağlanır | `startTransfer.dial.failed` `ECONNREFUSED` | Anında ve açık hata |

## B. Temel aktarım (her yön için tekrarlanır: M→iOS, iOS→M, M→Android, Android→M, iOS→Android)

| # | Senaryo | Beklenen log olayları | Doğrulama |
|---|---------|----------------------|-----------|
| B1 | 5 MB tek dosya | `transfer/send.file.begin` → `send.file.end` → alıcıda `receive.file.written` → `receive.file.verified` | Checksum eşleşir, `receive.done errors:[]` |
| B2 | 64 KB altı dosya (fileBatch yolu) | alıcıda `receive.manifest`, hata yok | Dosya oluşur |
| B3 | 200 dosyalı klasör (yalnız M→T) | `receive.manifest entries:200`, `receive.done filesTransferred:200` | Eksik dosya uyarısı yok |
| B4 | Türkçe/emoji isimli dosyalar | isimler log satırlarında bozulmamış görünür | Hedefte isim birebir |
| B5 | 4 MB tam chunk sınırı | `send.file.begin chunks:1`, `receive.file.verified` | Checksum eşleşir |

## C. GB seviyesi (asıl kapsam)

> Cihazda en az **2× dosya boyutu kadar** boş alan bırakın.
> Android: `adb shell df -h /data`, iOS: Ayarlar → Genel → iPhone Depolama.

| # | Senaryo | Beklenen log olayları | Kabul kriteri |
|---|---------|----------------------|---------------|
| C1 | M → T, 1 GB tek dosya | `send.file.progress` %10 aralıklarla, `receive.file.written peakReorderBuffer` | Checksum eşleşir; `peakReorderBuffer` < 16 |
| C2 | T → M, 1 GB tek dosya | T'de `send.file.hash.done` (native hash), `send.file.progress` | Uygulama çökmez; hız > 5 MB/s |
| C3 | M → T, 4 GB tek dosya | `receive.manifest largest:4.00GB`, offset'ler 4 GB'ı aşar | 32-bit offset taşması yok, checksum eşleşir |
| C4 | 4 × 512 MB eşzamanlı | `closeAll bytesPerChannel` dört kanalda da > 0 | Dört kanal da yük taşır |
| C5 | C1 sırasında uygulamayı arka plana al, 30 sn bekle, geri dön | iOS'ta `socket.error`/`receive.stalled` veya normal devam | Ya temiz hata ya da kaldığı yerden devam — **sessiz yarım dosya olmamalı** |
| C6 | C1 sırasında Wi-Fi'yi kapat | `receive.stalled` (30 sn) veya `receive.control.closedEarly` | Yarım dosya diskte kalmaz (`receive.discardPartials`) |
| C7 | Hedef cihazın deposu dolarken 4 GB gönder | `receive.write.failed` (`ENOSPC`) | Açık hata; sessiz kesilme yok |

## D. Kesinti ve iptal

| # | Senaryo | Beklenen log olayları | Kabul kriteri |
|---|---------|----------------------|---------------|
| D1 | Aktarım ortasında gönderen iptal eder | `cancel.local`, alıcıda `receive.cancelled.byPeer`, `receive.discardPartials` | Hedefte yarım dosya yok |
| D2 | Aktarım ortasında alan uygulamayı öldürür | Gönderende `peer.failed` / `write.channelClosed` | Gönderen **asılı kalmaz**, hata döner |
| D3 | Aktarım ortasında telefonu uçak moduna al | `receive.stalled` ≤ 30 sn | Oturum kapanır, hata raporlanır |
| D4 | Aynı çift arka arkaya 5 aktarım | `listen.failed` **hiç yok** | Port sızıntısı yok |

## E. Depolama ve izinler

| # | Senaryo | Beklenen log olayları | Kabul kriteri |
|---|---------|----------------------|---------------|
| E1 | Android 13+ ilk kurulumda dosya seçimi | `send.scan.rootFailed` **yok** | Seçilen dosya okunur |
| E2 | iOS'ta paylaşılan dosya URI'si zaman aşımına uğrar | `send.scan.rootFailed` ya da `send.file.readFailed` | Hata mesajı sebebi söyler |
| E3 | Alınan dosyaların izinleri | masaüstünde dosya okunabilir (`chmod 000` regresyonu) | Dosya çift tıkla açılır |

---

## Sonucun raporlanması

Her senaryo için:
1. `__qs.logs.dumpLogs(sid)` ile o oturumun JSONL dökümünü al (sid, log
   satırlarında köşeli parantez içinde görünür).
2. `tests/device/collect-logs.sh <android|ios>` ile dosyaları çek.
3. Başarısız adımda dökümdeki **ilk `level:"error"` satırı** kök nedeni verir;
   `err.code` (ECONNREFUSED/ENOSPC/ETIMEDOUT…) ve `data` alanı (hangi dosya,
   kaçıncı byte, hangi kanallar açıktı) teşhis için yeterlidir.
