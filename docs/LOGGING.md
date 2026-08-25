# QuickShare loglama

Tek bir yapılandırılmış log modeli hem masaüstünde (`shared/logger.ts`) hem
mobilde (`mobile/src/shared/logger.ts`, birebir ayna) kullanılır.

## Kayıt biçimi

```jsonc
{
  "ts": 1755940000123,
  "level": "error",
  "scope": "transfer",          // pairing | transfer | channels | discovery | app | process
  "event": "receive.write.failed", // sabit, grep'lenebilir olay adı
  "sid": "a1b2c3d4",            // korelasyon kimliği: bir oturumun tüm satırları
  "data": { "path": "film.mkv", "offset": 3221225472, "written": 3221225472, "size": 5368709120 },
  "err": {
    "name": "Error", "message": "ENOSPC: no space left on device",
    "code": "ENOSPC", "errno": -28, "syscall": "write",
    "stack": "...", "causes": [ /* cause zinciri */ ]
  }
}
```

`sid`, eşleşme kurulurken üretilir ve o oturumun **pairing / channels /
transfer** satırlarının hepsinde aynıdır. Bir aktarımın tam hikâyesini
almak için `grep '"sid":"a1b2c3d4"'` yeterlidir.

## Nerede saklanır

| Platform | Yer |
|----------|-----|
| Masaüstü | `<userData>/logs/quickshare-<pid>.jsonl` (32 MB'ta döner, son 10 dosya tutulur). Yolu UI'dan `getLogFile` IPC'si ile alınır. |
| Mobil | `<CacheDir>/quickshare-logs/quickshare.jsonl` (8 MB) + bellekte son 3000 kayıt |

Seviye: `QUICKSHARE_LOG_LEVEL=trace|debug|info|warn|error` (varsayılan: geliştirmede
`debug`, üretimde `info`). Çalışırken değiştirmek için masaüstünde `setLogLevel`
IPC'si, mobilde `__qs.logs.setLevel('debug')`.

## Hata anında ne yakalanır

| Olay | İçerdiği teşhis |
|------|-----------------|
| `pairing/startTransfer.dial.failed` | host, port, mod + `ECONNREFUSED` (uygulama kapalı) / `ETIMEDOUT`,`EHOSTUNREACH` (ağ yolu yok) |
| `pairing/auto.rejected` | `knownPeer`, `tokenPresent`, `tokenMatches` — güvenin neden düştüğü |
| `pairing/confirm.timeout` | hangi tarafın onaylamadığı (`localConfirmed`/`remoteConfirmed`) |
| `channels/listen.failed` | port + `EADDRINUSE` (ikinci kopya / sızmış dinleyici) |
| `channels/write.channelClosed` | kanal indeksi — yazma sırasında kopan kanal |
| `channels/decode.failed` | kanal, o ana kadar geçen bayt — bozuk çerçevenin yeri |
| `transfer/send.file.failed` | dosya, offset, kaçıncı chunk, kanal istatistikleri |
| `transfer/receive.write.failed` | hedef yol, offset, yazılan/toplam — `ENOSPC`/`EIO` |
| `transfer/receive.file.checksumMismatch` | beklenen ve gerçekleşen özet + diskteki boyut |
| `transfer/receive.chunk.orphanBuffered` / `orphanOverflow` | `fileBegin` gelmeden biriken chunk sayısı — kontrol/veri sırası bozulması |
| `transfer/receive.stalled` | kaç sn sessizlik, hangi dosyalar yarım, kanal durumu, son kanal hatası |
| `transfer/receive.control.closedEarly` | kopma anındaki dosya/bayt sayacı ve kanal istatistikleri |
| `transfer/receive.incomplete` | beklenen/alınan dosya, yarım kalanlar, sahipsiz chunk'lar |
| `transfer/receive.file.declined` | atlanma **nedeni**: `path-rejected` / `conflict-skip` / `mapped-root-denied` |

### Kaldığı yerden devam (resume) olayları

| Olay | Anlamı |
|------|--------|
| `pairing/resume.offered` | Alıcı bilinen bir oturum buldu; kaç dosya, kaç bayt devam noktası bildirdi |
| `pairing/resume.autoAccepted` | Sürdürülen oturum kullanıcıya tekrar sorulmadan kabul edildi |
| `pairing/resume.scheduled` | Kopma sürdürülebilir sayıldı; kaçıncı deneme, ne kadar sonra |
| `pairing/resume.dialed` | Yeniden bağlantı kuruldu |
| `pairing/resume.dialFailed` | Yeniden bağlanma denemesi başarısız; bir sonraki denemeye geçilir |
| `pairing/resume.skipped` | Devam edilmedi + **nedeni** (eşleşme tamamlanmadı / eş güvenilir değil) |
| `pairing/resume.exhausted` | Denemeler tükendi; oturum kalıcı olarak başarısız |
| `transfer/send.resume` | Gönderici devam durumunu aldı: kaç dosya bitmiş, kaç bayt atlanacak |
| `transfer/send.file.alreadyDone` | Dosya önceki turda tamamlanmış, hiç gönderilmiyor |
| `transfer/send.file.begin` `resumeFrom` | Bu dosya kaçıncı bayttan itibaren gönderiliyor |
| `transfer/receive.resume.rejected` | Gönderici devam istedi ama parça dosyası kısa — baştan alınıyor |
| `transfer/receive.keepPartials` | Yarım dosyalar korundu (oturum sürdürülebilir) |
| `transfer/receive.discardPartials` | Yarım dosyalar silindi (iptal veya sürdürülemez kesinti) |

Ayrıca her aktarımın sonunda `send.done` / `receive.done` satırı; süre, MB/s,
kanal başına bayt dağılımı, geri basınç bekleme sayısı ve süresi, chunk
sayaçları ve checksum başarısızlıklarını tek satırda özetler.

## Mobilde log toplama

```js
__qs.logs.dumpLogs()          // tümü -> dosya yolu döner
__qs.logs.dumpLogs('a1b2c3')  // yalnızca o oturum
__qs.logs.logFilePath()
```

Canlı akış: `adb logcat -s ReactNativeJS:V` (Android),
`xcrun simctl spawn booted log stream --predicate 'processImagePath CONTAINS "QuickShare"'` (iOS).
