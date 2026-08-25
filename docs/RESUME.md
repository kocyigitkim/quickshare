# Kaldığı yerden devam (oturum tabanlı resume)

Bağlantı kopan bir aktarım, otomatik yeniden bağlanınca **kalınan bayttan**
sürer. Baştan başlamaz, tamamlanmış dosyaları tekrar göndermez.

## Tasarım

### Oturum kimliği

Kullanıcı bir aktarım başlattığında gönderici bir `sessionId` üretir ve planı
(kökler + çakışma politikası) kalıcılaştırır. `sessionId`, `hello` çerçevesine
eklemeli bir alan olarak eklenir — desteklemeyen eşler alanı yok sayar ve
aktarım eski davranışla (baştan) çalışır.

### Devam noktasının bildirilmesi

Alıcı, eşleşmeyi onaylarken gönderdiği `paired` ack'ine devam durumunu ekler:

```jsonc
{ "kind": "paired", "reconnectToken": "…",
  "resume": { "sessionId": "…", "files": [
    { "relativePath": "film.mkv", "committed": 3221225472, "done": false },
    { "relativePath": "notlar.pdf", "committed": 812345,   "done": true  }
  ]}}
```

`committed`, dosyanın **0'dan itibaren kesintisiz** (delik olmayan) yazılmış
bayt sayısıdır. Chunk'lar 4 paralel kanaldan sırasız geldiği için diskteki
dosya boyutu bu sayıdan büyük olabilir; devam noktası her zaman kesintisiz
önektir. Gönderici `fileBegin` çerçevesine `resumeFrom` ekleyip oradan başlar,
`done: true` olan dosyaları hiç göndermez.

### Yarım dosyalar: `.qspart`

Alıcı, doğrulanmamış içeriği **hiçbir zaman** nihai dosya adına yazmaz.
Yazım `<hedef>.qspart` üzerinde yapılır ve dosya ancak SHA-256 doğrulandıktan
sonra `rename` ile nihai adına taşınır. Bu sayede:

- kopma anında hedef klasörde yarım bir dosya "teslim edilmiş gibi" görünmez,
- yarım içerik silinmeden korunabilir ve devam edilebilir.

Devam ederken parça dosyası `committed` uzunluğuna kırpılır (deliklerin
ötesindeki baytlar atılır), böylece dosya bütünlüğü garanti altındadır.

### Kalıcı günlük

Alıcı ilerlemeyi `receive-sessions.json` (mobilde AsyncStorage) içinde tutar.
Her chunk'ta değil, en fazla `sessionJournalIntervalMs` (2 sn) aralıkla yazılır
— 20 GB'lık bir aktarımda chunk başına fsync kabul edilemez bir maliyet olurdu.
Süreç aniden ölürse günlük biraz geride kalır; devam ederken
`min(günlük, diskteki parça boyutu)` alınır, yani birkaç MB tekrar edilir ama
doğruluk bozulmaz.

Yarım oturumlar `sessionRetentionMs` (7 gün) sonunda parça dosyalarıyla
birlikte temizlenir.

### Otomatik yeniden bağlanma

Gönderici kopmayı fark ettiğinde (`peer.failed` gönderim sürerken) oturum
`failed` olmaz; `reconnecting` durumuna geçer ve geri çekilmeli olarak yeniden
bağlanır: `1s, 2s, 4s, 8s, 15s, 15s, 30s, 30s, 60s, 60s`. Aynı `peerId`
korunur, yani arayüzde tek bir aktarım devam ediyor gibi görünür.

**Yeniden bağlanma yalnızca şu koşullarda denenir:**

| Koşul | Neden |
|-------|-------|
| Eşleşme tamamlanmış (`finalized`) | Karşı taraf bizi reddettiyse tekrar denemek boşuna ve kullanıcıyı geri bildirimsiz bırakır |
| Eş güvenilir | Aksi halde her denemede kullanıcıdan yeniden kod onayı istenirdi |
| Kullanıcı iptal etmemiş | İptal kesin bir karardır |
| Oturum kaydı hâlâ var ve tamamlanmamış | — |

Sürdürülen bir oturum alıcıda **tekrar sorulmaz**: kullanıcı bu aktarımı ilk
turda zaten onayladı (`resume.autoAccepted`).

### İptal

Kullanıcı iptali sürdürülebilir bir kesinti değildir: gönderici oturum kaydını
siler, alıcı `cancel` çerçevesiyle parça dosyalarını ve oturum kaydını temizler.

## Sınırlar

- Devam noktası **dosya bazındadır**; bir dosyanın içindeki delikler kırpılır.
- Alıcı hedef kökü ilk turda belirlenir ve sürdürülen oturumda değiştirilemez
  (yarım dosyalar orada duruyor).
- Checksum uyuşmazsa parça dosyası silinir ve o dosya baştan alınır — bozuk
  içerik üzerine devam edilmez.

## Testler

`tests/e2e/resume.test.ts`:

| Test | Doğruladığı |
|------|-------------|
| veri kanalları kopunca… | %30'da RST ile kopma → otomatik yeniden bağlanma → `resumeFrom > 0` → gönderilen ham bayt dosya boyutunun 1.5 katından az → SHA-256 birebir → `.qspart` artığı yok |
| çok dosyalı aktarımda… | Tamamlanmış dosyalar (`send.file.alreadyDone`) tekrar gönderilmiyor; beş dosyanın da checksum'u tutuyor |
| mobil alıcı da… | Mobil yığında `.qspart` + kırpma + append yolu ve yeniden sıralama tamponu ile devam |
| kullanıcı iptali… | İptalden sonra yeniden bağlanma denenmiyor, artık kalmıyor |
