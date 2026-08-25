# QuickShare — Mobil dağıtım (Android / iOS)

Masaüstü için: [`RELEASE.md`](RELEASE.md).

---

## 1. Android

### 1.1 Yapı zinciri (bu makinede doğrulandı)

```bash
export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
export PATH="$JAVA_HOME/bin:$PATH"
cd mobile/android
```

`local.properties` içindeki `sdk.dir` makineye özgüdür ve gitignore'ludur.
SDK yoksa: Android command-line tools indirilip `sdkmanager` ile
`platform-tools`, `platforms;android-37.0`, `build-tools;37.0.0`,
`ndk;27.1.12297006`, `cmake;3.22.1` kurulur.

> Paket adı tuzağı: repoda `platforms;android-37` **yok**. Google artık
> minor sürümlü isim kullanıyor — doğru ad `platforms;android-37.0`.

### 1.2 İmzalama

Yayın anahtarı **depoda tutulmaz**. `app/build.gradle` şu dört değeri
`~/.gradle/gradle.properties`'ten ya da ortam değişkenlerinden okur:

```properties
QUICKSHARE_STORE_FILE=/mutlak/yol/quickshare-release.keystore
QUICKSHARE_STORE_PASSWORD=...
QUICKSHARE_KEY_ALIAS=quickshare
QUICKSHARE_KEY_PASSWORD=...
```

Anahtar üretimi (bir kez, **yedekleyin — kaybederseniz uygulamayı bir daha
güncelleyemezsiniz**):

```bash
keytool -genkeypair -v -storetype PKCS12 \
  -keystore quickshare-release.keystore \
  -alias quickshare -keyalg RSA -keysize 2048 -validity 10000
```

Değerler tanımlı değilse derleme kırılmaz ama **debug anahtarına düşer** ve
şu uyarıyı basar:

```
UYARI: release derlemesi DEBUG anahtarıyla imzalanıyor.
Bu paket dağıtılamaz (Play Store reddeder).
```

Debug anahtarı Android SDK ile birlikte gelir, yani **herkeste aynıdır**:
Play Store reddeder; yan yüklemede ise saldırgan sizin uygulamanızın
"güncellemesi" gibi görünen bir paket imzalayabilir.

İmza şemaları: v2 + v3 açık. minSdk 24 olduğu için v1 (JAR) imzası
gereksizdir ve AGP zaten atlar. v3, ileride anahtar döndürmeyi mümkün kılar.

### 1.3 Paket üretimi

```bash
# Play Store için (zorunlu format): AAB
./gradlew bundleRelease            # -> app/build/outputs/bundle/release/app-release.aab

# Yan yükleme / doğrudan dağıtım: APK
./gradlew assembleRelease          # -> app/build/outputs/apk/release/app-release.apk
```

### 1.4 Ölçülen sonuçlar

| Paket | Boyut | Not |
|---|---|---|
| `app-debug.apk` | 212 MB | JS bundle gömülü değil (Metro'dan çekilir) |
| `app-release.apk` | 104 MB | 4 ABI tek pakette |
| `app-release.apk` (R8 açık) | 96 MB | Kazanç yalnızca 8 MB |
| `app-release.aab` | 69 MB | Play cihaz başına ABI ayırır |

Release APK içinde doğrulananlar:
- `assets/index.android.bundle` (2.7 MB) gömülü ✓
- Bundle **Hermes bytecode** (`c6 1f bc 03` sihirli baytları), düz JS değil ✓
- `application-label:'QuickShare'`, adaptive icon launcher ikonu olarak seçili ✓
- ABI'ler: `arm64-v8a`, `armeabi-v7a`, `x86`, `x86_64` ✓

### 1.5 R8 (kod küçültme) — açılmadı, gerekçesi

`enableProguardInReleaseBuilds` şablon varsayılanı olan `false` bırakıldı.

`true` ile derleme **temiz geçiyor** (`minifyReleaseWithR8` başarılı, ek keep
kuralı gerekmedi) ancak:

- Kazanç yalnızca 8 MB — paketin ağırlığı native kütüphaneler ve ML Kit
  barkod modelleri, onlara R8 dokunmuyor.
- R8'in derlenmesi **çalışacağı anlamına gelmez**: yansıma (reflection)
  üzerinden çözülen sınıflar yalnızca çalışma zamanında patlar. Bu makinede
  emülatör/cihaz olmadığı için çalışma zamanı doğrulanamadı.

Açmadan önce gerçek cihazda tam bir aktarım turu koşun
(`tests/device/checklist.md` bölüm B ve C), sonra `true` yapın.

### 1.6 Boyut

104 MB tek APK büyük. Play kullanıyorsanız AAB bunu cihaz başına ~30-40 MB'a
indirir. Doğrudan APK dağıtacaksanız ABI ayrımı ekleyin:

```gradle
splits { abi { enable true; reset(); include "arm64-v8a", "armeabi-v7a"; universalApk false } }
```

### 1.7 Doğrulanmayanlar

- **Cihazda/emülatörde çalıştırma.** `emulator` paketi kurulu değil, tanımlı
  AVD yok, `adb devices` boş. Release APK'nın açıldığı, aktarım yaptığı ve
  splash'in doğru göründüğü **görsel olarak doğrulanmadı**.
- **R8 açıkken çalışma zamanı** (yukarıya bakın).
- `gradle.properties`'te `edgeToEdgeEnabled=true` var ama `AppTheme` artık
  `Theme.AppCompat.NoActionBar` (DayNight değil). Derlemeyi engellemiyor;
  RN 0.87 edge-to-edge davranışıyla etkileşimi cihazda görülmeli.

---

## 2. iOS

### 2.1 Bilinen tuzak: bayat codegen

Yeni bir native UI bağımlılığı eklendiğinde **mutlaka** `pod install`
çalıştırın. Aksi halde `ios/build/generated/ios/ReactCodegen/RCTThirdPartyComponentsProvider.mm`
eski (hatta boş) kalır ve Fabric bileşenleri kayıtsız olur. Belirti:

```
Unimplemented component: <RNSScreenStack>
Failed to call into JavaScript module method RCTEventEmitter.receiveEvent()
```

Çözüm:

```bash
cd mobile/ios && rm -rf build/generated && pod install
```

Bu tam olarak bu projede bir kez yaşandı ve uygulamayı açılışta tamamen
kilitliyordu.

### 2.2 Derleme

```bash
cd mobile/ios
xcodebuild -workspace QuickShareMobile.xcworkspace -scheme QuickShareMobile \
  -configuration Release -sdk iphoneos -destination 'generic/platform=iOS' \
  -derivedDataPath build/Release archive
```

Doğrulanan: **Debug** derlemesi (simülatör) başarılı, uygulama redbox'sız
açılıyor, `CFBundleDisplayName=QuickShare`, `CFBundleIdentifier=com.quicksharemobile`,
`UIUserInterfaceStyle=Dark`, Assets.car içinde 23 AppIcon + LaunchLogo.

**Release/arşiv derlemesi ve App Store yüklemesi denenmedi** — Apple
Developer hesabı ve dağıtım sertifikası gerekiyor.

### 2.3 App Store kontrol listesi

- [x] AppIcon **alfasız ve köşeleri yuvarlanmamış** (alfa içeren ikon reddedilir)
- [x] Kullanılmayan `NSLocationWhenInUseUsageDescription` (boş dize) kaldırıldı — boş purpose string reddedilir
- [x] `NSLocalNetworkUsageDescription` + `NSBonjourServices` dolu
- [x] `NSCameraUsageDescription` dolu (QR tarama)
- [ ] Bundle kimliği Developer hesabınızdaki App ID ile eşleşmeli
- [ ] `UIFileSharingEnabled=true` bilinçli mi? Alınan tüm dosyalar Dosyalar
      uygulamasında görünür olur.

---

## 3. Her iki platform için ortak açık konu

Aktarım **şifrelenmemiş** düz TCP ve `reconnectToken` ağda açık gidiyor.
Mağaza incelemesi bunu engellemez ama gizlilik beyanınızda belirtilmeli;
paylaşımlı Wi-Fi'da gerçek bir risktir. Detay: denetim bulgusu #7.
