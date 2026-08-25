# Gerçek cihaz koşusu (iOS / Android)

`tests/e2e` altındaki paket, mobil **üretim kodunun** masaüstüyle tel
uyumluluğunu gerçek TCP/UDP üzerinde doğrular; ancak React Native native
modülleri Node karşılıklarıyla değiştirilmiş halde çalışır. Cihaz çalışma
zamanına özgü davranışlar — Hermes bellek limitleri, iOS arka plan askıya
alma, Android depolama izinleri, gerçek Wi-Fi radyosu, `react-native-blob-util`
native `slice`/`writeStream` performansı — yalnızca cihazda görülür.

Bu dizin o katmanı kapsar.

## Ön koşullar

- Masaüstü uygulaması aynı Wi-Fi ağında çalışıyor olmalı (`npm run electron:dev`).
- Telefon ve bilgisayar **aynı alt ağda** olmalı; misafir Wi-Fi ve AP isolation
  UDP yayınını (ve çoğu zaman TCP'yi) engeller.
- iOS: Xcode + `xcrun simctl` ya da kabloyla bağlı cihaz.
- Android: `adb devices` cihazı görüyor olmalı.

## 1. Uygulamayı kur ve logu yakala

```bash
# Android
./tests/device/run-android.sh          # kurar, başlatır, logu tests/.artifacts/android.log dosyasına yazar

# iOS (simülatör veya bağlı cihaz)
./tests/device/run-ios.sh
```

Her iki betik de log seviyesini `debug`e çeker ve yalnızca QuickShare'in
yapılandırılmış satırlarını (`scope/event` biçimli JSON) süzer.

## 2. Test senaryolarını yürüt

`tests/device/checklist.md` içindeki senaryoları sırayla uygula. Her senaryo
için beklenen log olayları listelenmiştir; olay yoksa o adım geçmemiştir.

## 3. Cihaz loglarını topla

Uygulama içinden (DEV modda) Hermes konsolunda:

```js
await __qs.logs.dumpLogs()        // tüm oturumların JSONL dökümü, dosya yolunu döner
await __qs.logs.dumpLogs('a1b2c3') // yalnızca o aktarım oturumunun (sid) satırları
__qs.logs.logFilePath()            // sürekli yazılan log dosyası
```

Dosyayı çekmek için:

```bash
# Android
adb pull "$(adb shell run-as com.quicksharemobile ls cache/quickshare-logs)"  # ya da paylaş menüsü
# iOS simülatör
xcrun simctl get_app_container booted org.reactjs.native.example.QuickShareMobile data
```

## 4. Büyük dosya koşusu

`checklist.md` içindeki "GB seviyesi" bölümü, cihazda 1 GB ve 4 GB dosyalarla
belleğin sabit kaldığını ve checksum'un tuttuğunu doğrular. Bu, masaüstü
paketinde ölçülemeyen tek şeydir: Hermes'in gerçek bellek tavanı.
