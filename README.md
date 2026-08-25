<p align="center">
  <img src="assets/banners/readme-banner.png" alt="QuickShare" width="800">
</p>

<p align="center">
  Aynı yerel ağdaki cihazlar arasında dosya ve klasör aktarımı.<br>
  <strong>macOS · Windows · Linux · iOS · Android</strong>
</p>

---

## Ne yapar

- **Keşif** — UDP yayınıyla aynı ağdaki cihazlar otomatik görünür; QR ile de eşleşilebilir.
- **Eşleşme** — İlk bağlantıda iki ekranda aynı 6 haneli kod doğrulanır; sonrası token ile sessiz.
- **Aktarım** — 4 paralel TCP kanalı, 4 MB'lık chunk'lar, her dosya için SHA-256 doğrulaması.
- **Kaldığı yerden devam** — Bağlantı koparsa oturum hatırlanır ve otomatik yeniden bağlanıp kalınan bayttan sürer. Ayrıntı: [`docs/RESUME.md`](docs/RESUME.md).

Ölçülen: **20 GB (5 × 4 GB) tek oturumda 33 sn / 619 MB/s**, bellek sabit.

## Geliştirme

```bash
npm install
npm run electron:dev      # masaüstü (Vite + Electron)

cd mobile && npm install
npm run ios               # veya: npm run android
```

## Test

```bash
npm run test:e2e          # tüm uçtan uca paket
npm run test:e2e:stress   # 6 yön × 100 tur bağlantı stresi
npm run test:e2e:mega     # 5 × 4 GB = 20 GB
```

Testler iki ayrı OS sürecini gerçek TCP/UDP üzerinden konuşturur; mobil taraf
üretim React Native kodudur. Kapsam ve gerçek cihaz koşusu:
[`tests/README.md`](tests/README.md).

## Dokümanlar

| | |
|---|---|
| [`docs/LOGGING.md`](docs/LOGGING.md) | Yapılandırılmış loglama, korelasyon kimliği, hata teşhis alanları |
| [`docs/RESUME.md`](docs/RESUME.md) | Oturum tabanlı kaldığı yerden devam |
| [`docs/BRANDING.md`](docs/BRANDING.md) | İkon/banner üretimi ve platform yerleşimi |
| [`tests/README.md`](tests/README.md) | Test paketi |
| [`tests/device/checklist.md`](tests/device/checklist.md) | Gerçek cihaz test senaryoları |
