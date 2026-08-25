# QuickShare — Dağıtım (Release) Rehberi

> Bu belge **masaüstü** (Electron) dağıtımını kapsar.
> Android ve iOS için: [`RELEASE-MOBILE.md`](RELEASE-MOBILE.md).

Bu belge QuickShare masaüstü uygulamasının paketlenmesi, imzalanması ve
dağıtılması için gereken her şeyi anlatır. Yapılandırma `package.json` içindeki
`build` alanındadır (electron-builder 24).

---

## 1. Hızlı komutlar

| Komut | Ne yapar |
| --- | --- |
| `npm run build` | Renderer (`dist/`) + ana süreç (`dist-electron/`) derlemesi |
| `npm run dist:dir` | Paketlenmemiş uygulama (`release/<platform>-<arch>-unpacked/`) — en hızlı doğrulama |
| `npm run dist:mac` | macOS DMG (arm64 + x64) |
| `npm run dist:win` | Windows NSIS kurulumu (x64 + arm64) |
| `npm run dist:linux` | Linux AppImage + .deb (x64 + arm64) |

`npx electron-builder --dir -m|-w|-l` ile tek platformu hızlıca deneyebilirsin;
electron-builder eksik Electron ikililerini GitHub'dan indirir (ilk çalıştırmada
internet gerekir, sonrası `~/Library/Caches/electron` önbelleğinden gelir).

Çıktı dizini: `release/` (`.gitignore` içinde).
Yapı kaynakları (`buildResources`): `assets/desktop/` — `build/` dizini
`.gitignore`'da olduğu için bilinçli olarak buraya taşındı.

---

## 2. macOS: imzalama ve notarization

### 2.1 Neden App Sandbox yok

`assets/desktop/entitlements.mac.plist` içinde **`com.apple.security.app-sandbox`
bilerek yok**. `__apps__` özelliği (`electron/apps.ts`) alıcı tarafta
`/Applications`, `~/Library/Application Support`, `~/Library/Preferences` ve
`~/Library/Containers` altına yazar. Sandbox açılsaydı bu yollar uygulamanın
container'ına yönlendirilir ve özellik tamamen bozulurdu.

Sonuç: **dağıtım kanalı Developer ID + notarization'dır, Mac App Store değildir.**

Verilen yetkiler (gereksiz hiçbir şey eklenmedi):

| Entitlement | Neden |
| --- | --- |
| `cs.allow-jit` | V8 JIT — Electron olmazsa olmaz |
| `cs.allow-unsigned-executable-memory` | V8'in kod ürettiği sayfalar |
| `cs.disable-library-validation` | Electron Framework + native modüllerin yüklenmesi |
| `network.server` / `network.client` | 47100/47101 kontrol portları, 47110-47113 veri kanalları, mDNS keşfi |
| `files.user-selected.read-write` | NSOpenPanel ile seçilen dosya/klasörler |

Son iki grup sandbox kapalıyken teknik olarak no-op'tur; niyeti belgelemek ve
ileride sandbox'lı bir varyant üretilirse doğru temeli bırakmak için duruyor.
`cs.allow-dyld-environment-variables` **eklenmedi** — QuickShare `DYLD_*`
kullanmıyor ve bu yetki Hardened Runtime'ı gereksiz yere zayıflatır.

Helper süreçler (`entitlements.mac.inherit.plist`) yalnızca üç JIT yetkisini
alır; tüm soket ve dosya işlemleri ana süreçte yapıldığı için helper'lara ağ/dosya
yetkisi verilmez. `com.apple.security.inherit` **kullanılmaz** (yalnızca
sandbox'lı uygulamalarda anlamlıdır).

Kullanıcı verisine erişim (Masaüstü / Belgeler / İndirilenler / harici disk) TCC
ile yönetilir — entitlement değil, `build.mac.extendInfo` içindeki
`NS*UsageDescription` metinleri ve kullanıcının onayı belirler.

### 2.2 Ön koşullar (kullanıcının yapması gerekenler)

1. **Apple Developer Program üyeliği** (yıllık, 99 USD). Team ID'yi
   <https://developer.apple.com/account> → Membership sayfasından not al
   (10 karakter, ör. `A1B2C3D4E5`).
2. **"Developer ID Application" sertifikası** üret ve Anahtar Zinciri'ne kur:
   Xcode → Settings → Accounts → Manage Certificates → `+` → *Developer ID
   Application*. Doğrula:
   ```sh
   security find-identity -v -p codesigning | grep "Developer ID Application"
   ```
   electron-builder bu kimliği anahtar zincirinden otomatik bulur; ayrıca bir
   şey ayarlamana gerek yok. (CI için: `.p12` dosyasını base64'leyip
   `CSC_LINK` + `CSC_KEY_PASSWORD` ortam değişkenleriyle ver.)
3. **App-specific password** üret: <https://appleid.apple.com> → Sign-In and
   Security → App-Specific Passwords → `+`. `xxxx-xxxx-xxxx-xxxx` biçiminde bir
   şifre verir.
4. **Xcode Command Line Tools** kurulu olsun (`xcrun notarytool` ve
   `xcrun stapler` bu araçlardan gelir): `xcode-select --install`.

### 2.3 Notarization'lı yayın

```sh
export APPLE_ID="apple-hesabin@example.com"
export APPLE_APP_SPECIFIC_PASSWORD="xxxx-xxxx-xxxx-xxxx"
export APPLE_TEAM_ID="A1B2C3D4E5"

npm run dist:mac
```

Akış:

1. electron-builder `.app`'i Hardened Runtime + yukarıdaki entitlements ile imzalar.
2. `afterSign` kancası (`assets/desktop/notarize.cjs`) devreye girer:
   `ditto` ile zip'ler → `xcrun notarytool submit --wait` → `xcrun stapler staple`.
3. DMG üretilir ve o da imzalanır.

Doğrulama:

```sh
spctl -a -vvv -t install "release/mac-arm64/QuickShare.app"   # → accepted, source=Notarized Developer ID
xcrun stapler validate "release/mac-arm64/QuickShare.app"
```

### 2.4 Kimlik bilgisi yoksa ne olur (yerel geliştirme)

Kimlik bilgileri **koda gömülmez**; hepsi ortam değişkeninden okunur ve eksikse
adım sessizce atlanır:

* `APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID` üçünden biri
  eksikse kanca "atlandı" yazıp çıkar → yerel `--dir` derlemeleri kırılmaz.
* Anahtar zincirinde Developer ID sertifikası yoksa electron-builder imzalamayı
  atlar; kanca ayrıca `codesign -dv` ile kontrol eder ve imzasız/ad-hoc bir
  uygulamayı notarization'a göndermeye kalkışmaz.
* `SKIP_NOTARIZE=1` → kimlik bilgileri tanımlıyken bile atlar.
* `CSC_IDENTITY_AUTO_DISCOVERY=false` → imzalamayı da tamamen kapatır.

`build.mac.notarize` **`false`** bırakıldı; notarization'ın tek yolu bu kancadır
(electron-builder'ın gömülü notarize'ı kimlik bilgisi yokken derlemeyi kırıyor).

> Güvenlik notu: `notarytool` şifreyi argüman olarak alır, yani süreç listesinde
> (`ps`) kısa süre görünür. Paylaşılan bir makinede yayın alıyorsan önce
> `xcrun notarytool store-credentials` ile bir anahtar zinciri profili oluşturup
> kancayı `--keychain-profile` kullanacak şekilde değiştirmeyi düşün.

---

## 3. Windows

* Hedef: NSIS, `x64` + `arm64`.
* `oneClick: false` + `allowToChangeInstallationDirectory: true` → klasik
  "İleri / İleri / Kur" sihirbazı, kurulum dizini değiştirilebilir.
* `perMachine: false` → yönetici hakkı gerekmez, `%LOCALAPPDATA%\Programs\QuickShare`
  altına kullanıcı bazlı kurulur. (Tüm makineye kurulum istenirse `perMachine: true`
  yapılır; o zaman UAC yükseltmesi ister.)
* Masaüstü **ve** Başlat Menüsü kısayolu oluşturulur (`shortcutName: "QuickShare"`,
  `menuCategory: false` → Başlat Menüsü'nde alt klasör açmaz).
* Kaldırıcı: Denetim Masası'nda `QuickShare 1.0.0` adıyla görünür
  (`uninstallDisplayName`), `deleteAppDataOnUninstall: false` → kaldırma
  işlemi güvenilir eşleri, ayarları ve logları **silmez** (yeniden kurulumda
  eşleştirmeler korunur; tamamen temizlemek isteyen `%APPDATA%\QuickShare`
  dizinini elle siler).
* `app.setAppUserModelId('com.muhammet.quickshare')` ana süreçte ayarlanır —
  bildirimler ve görev çubuğu gruplaması bu olmadan kırılır.

**İmzalama (henüz yapılmadı):** Authenticode sertifikası (tercihen EV/OV, bir CA'dan)
alındığında `CSC_LINK` (base64 `.pfx`) + `CSC_KEY_PASSWORD` ortam değişkenleri
verilerek imzalanır; ek yapılandırma gerekmez. İmzasız kurulum SmartScreen
uyarısı gösterir.

---

## 4. Linux

* Hedefler: **AppImage** ve **deb**, `x64` + `arm64`.
* `.desktop` girdisi: `Name`, `GenericName`, `Comment`, `Keywords`,
  `Categories=Utility;Network;FileTransfer;`, `StartupNotify=true` ve
  **`StartupWMClass=QuickShare`** (bu olmadan GNOME/KDE görev çubuğunda pencere
  uygulama ikonuyla eşleşmez, jenerik ikonla ayrı bir giriş açar).
* **MIME türü bilerek tanımlanmadı.** Uygulama komut satırından dosya yolu
  argümanı almıyor (`main.ts` argv'yi işlemiyor), dolayısıyla "Birlikte aç"
  listesinde görünmesi kullanıcıyı yanıltırdı. Dosya ilişkilendirme istenirse
  önce `second-instance` / `open-file` argv işleme eklenmeli, sonra
  `linux.mimeTypes` tanımlanmalı.
* `.deb` üstverisi: `maintainer`, `synopsis`, `description`, `priority: optional`,
  `compression: xz` ve Electron 43'ün gerektirdiği paket bağımlılıkları
  (`libgtk-3-0`, `libnss3`, `libnotify4`, `libxss1`, `libxtst6`, `libatspi2.0-0`,
  `libuuid1`, `libsecret-1-0`, `xdg-utils`).
* `linux.description` **kısa** tutuldu. Sebep: app-builder-lib
  (`LinuxTargetHelper.computeDesktopEntry`) `desktop` nesnesini yazdıktan **sonra**
  `Comment` alanını `description` ile ezer. Uzun bir paragraf yazılırsa uygulama
  menüsündeki tooltip devasa olur. Uzun/çok satırlı Debian açıklaması isteniyorsa
  `deb.description` ayrı verilmelidir.
* `StartupWMClass=QuickShare` electron-builder'ın varsayılanıyla aynı (productName);
  yine de açıkça yazıldı ki `productName` değişirse gözden kaçmasın.

### macOS üzerinde .deb üretimi ÇALIŞMIYOR (doğrulandı)

`npx electron-builder --linux deb` bu makinede **exit 0 döner ama 96 baytlık,
bozuk bir `ar` arşivi üretir** — sessiz başarısızlık. Sebep: electron-builder'ın
paketlediği fpm 1.9.3, gerçek bir `dpkg-deb` bulamayınca macOS'un `ar` aracına
düşüyor ve dpkg'nin okuyamayacağı bir arşiv yazıyor.

Çözüm:

```sh
brew install dpkg      # dpkg-deb sağlar
npm run dist:linux
```

Üretilen paketi doğrula (boyut MB seviyesinde olmalı, 96 bayt değil):

```sh
dpkg-deb --info    release/QuickShare-1.0.0-linux-arm64.deb
dpkg-deb --contents release/QuickShare-1.0.0-linux-arm64.deb | grep -E "\.desktop|/opt/"
```

Alternatif: CI'da Linux runner kullan (orada `dpkg-deb` zaten vardır) ya da
`electronuserland/builder:wine` Docker imajıyla derle. **AppImage** hedefi macOS'ta
sorunsuz üretiliyor; electron-builder gerekli `appimage` aracını kendi indiriyor.

---

## 5. Sürüm ve üstveri

* `version` tek kaynak: `package.json`. Ana süreç `app.getVersion()` ile okur;
  renderer `window.quickshare.getAppVersion()` IPC'siyle
  `{ version, electron, chrome, platform, arch }` alır (hata bildirimi ve
  "Hakkında" gösterimi için).
* `appId: com.muhammet.quickshare` — macOS bundle id, Windows AppUserModelID ve
  `app.setAppUserModelId()` çağrısı **aynı** olmalı; değiştirilirse üçü birden
  değişmeli.
* Sürüm yükseltirken: `package.json` `version` → `npm run build` → `dist:*`.
  Artefakt adları `${productName}-${version}-${os}-${arch}.${ext}` desenindedir.

### Eksik kalanlar (kullanıcının doldurması gerekir)

**`homepage` şu an PLACEHOLDER: `https://example.com/quickshare`.** Uydurma bir
proje URL'si yazmak istemezdim (depoda git remote tanımlı değil), ama
electron-builder'ın `.deb` hedefi bu alanı **zorunlu** tutuyor: eksikken derleme
`Please specify project homepage` hatasıyla düşüyor. Bu yüzden derlemeyi
açmak için açıkça sahte olduğu belli bir değer konuldu ve yanına
`"//homepage"` açıklaması eklendi.

`repository` ve `bugs` **eklenmedi** (zorunlu değiller, uydurmak yanlış olurdu).
Genel dağıtıma çıkarken üçünü birden gerçek değerlerle doldur:

```jsonc
"homepage": "https://github.com/<kullanıcı>/quickshare",
"repository": { "type": "git", "url": "git+https://github.com/<kullanıcı>/quickshare.git" },
"bugs": { "url": "https://github.com/<kullanıcı>/quickshare/issues" }
```

`license: "UNLICENSED"` + `private: true` şu an tutarlı (npm'e yayınlanmayan,
kapalı kaynak bir uygulama). Açık kaynak yapılacaksa ikisi birden değişmeli.

---

## 6. Otomatik güncelleme — şu an KAPALI

`electron-updater` **bilinçli olarak eklenmedi** ve `build.publish` `null`
bırakıldı. Gerekçe:

1. **Yayın kanalı belli değil.** GitHub Releases mi, kendi HTTPS sunucusu mu,
   S3 mü — bu seçim yapılmadan `publish` yapılandırması ancak tahmin olurdu.
2. **İmzasız güncelleme kaynağı güvenlik açığıdır.** electron-updater indirdiği
   paketin bütünlüğünü platformun kod imzasına dayanarak doğrular:
   * macOS'ta Squirrel.Mac **geçerli bir imza zorunlu kılar** — imzasız/notarize
     edilmemiş uygulamada otomatik güncelleme hiç çalışmaz.
   * Windows'ta imzasız kurulumda doğrulanacak bir yayıncı adı olmaz; HTTPS
     dışında hiçbir garanti kalmaz. Sunucu ya da DNS ele geçirilirse saldırgan
     kullanıcıya keyfi kod dağıtır.

   Yani otomatik güncelleme, kod imzalama tamamlanmadan **açılmamalıdır**.

Açmak için gereken adımlar (sırayla):

1. macOS Developer ID imzası + notarization çalışır durumda olsun (bölüm 2).
2. Windows Authenticode sertifikası alınsın (bölüm 3).
3. Yayın hedefi seçilsin ve `package.json` içindeki `"publish": null` yerine
   ör. GitHub Releases konsun:
   ```jsonc
   "publish": [{ "provider": "github", "owner": "<kullanıcı>", "repo": "quickshare" }]
   ```
   (Özel sunucu için: `{ "provider": "generic", "url": "https://.../updates/", "channel": "latest" }`
   — mutlaka HTTPS.)
4. `build.mac.target` listesine **`zip`** eklensin. Squirrel.Mac yalnızca zip ile
   güncelleyebilir; DMG tek başına yetmez.
5. `npm i electron-updater` ve `main.ts` içine minimum kablolama:
   ```ts
   import { autoUpdater } from 'electron-updater'
   // Sadece paketlenmiş ve imzalı yapıda:
   if (app.isPackaged) {
     autoUpdater.logger = null            // logSink'e köprüle
     autoUpdater.autoDownload = false     // kullanıcıya sor, sessizce indirme
     void autoUpdater.checkForUpdates()
   }
   ```
6. Devam eden bir aktarım varken güncelleme kurulmamalı —
   `autoUpdater.quitAndInstall()` çağrısı `pairing.listSessions()` boşken
   yapılmalı, aksi halde aktarım yarıda kesilir.
7. `latest.yml` / `latest-mac.yml` / `latest-linux.yml` dosyaları yayın hedefine
   artefaktlarla birlikte yüklenmeli (electron-builder `--publish` ile üretir).

Bunlar tamamlanana kadar güncelleme yolu **manueldir**: yeni sürüm indirilip
elle kurulur.

---

## 7. Üretim davranışı notları

* **Tek örnek kilidi.** Kontrol portları (47100/47101) ve veri kanalları
  (47110-47113) sabit olduğundan ikinci bir kopya bu portları bind edemez ve
  sessizce bozulurdu. `app.requestSingleInstanceLock()` eklendi; ikinci kopya
  hemen çıkar ve `second-instance` olayı mevcut pencereyi geri getirip öne alır.
* **Test ortam değişkenleri.** `QUICKSHARE_PORT_BASE` ve `QUICKSHARE_USER_DATA`
  verildiğinde tek örnek kilidi uygulanmaz — bu değişkenler zaten "bilerek ikinci
  bir örnek çalıştır" anlamına gelir (E2E testleri böyle çalışıyor). Üretimde
  ikisi de tanımsızdır, dolayısıyla davranışa etkileri yoktur.
* **Pencere kapatma.** macOS'ta uygulama menü çubuğunda yaşamaya devam eder
  (alıcı taraf arka planda dinlemeli); Cmd+Q ile çıkılır, Dock ikonu pencereyi
  geri açar. Windows/Linux'ta pencere kapanınca uygulama tamamen çıkar — tepsi
  menüsünde "Çıkış" ögesi olmadığı için arka planda kalmak, kullanıcıya kapatma
  yolu bırakmayan bir süreç anlamına gelirdi.
* **Tray referansı.** `Tray` nesnesi modül seviyesinde tutuluyor; yerel değişkende
  bırakılırsa çöp toplayıcı ikonu bir süre sonra kaldırır (bilinen Electron tuzağı).

---

## 8. Bu yapılandırmanın doğrulanma durumu

Aşağıdakiler bu makinede (macOS arm64, Darwin 25.5) **gerçekten çalıştırıldı**:

| Hedef | Komut | Sonuç |
| --- | --- | --- |
| macOS `.app` (arm64) | `electron-builder --dir -m` | ✅ Hardened Runtime (`flags=0x10000(runtime)`) uygulandı, entitlements ana pakete ve helper'lara doğru yazıldı, `afterSign` kancası kimlik bilgisi yokken "atlandı" deyip temiz çıktı, paketlenmiş uygulama çökmeden açıldı |
| Windows unpacked (arm64) | `electron-builder --dir -w` | ✅ |
| Windows NSIS kurulumu (x64) | `electron-builder --win nsis --x64` | ✅ `QuickShare-1.0.0-win-x64-setup.exe` (103 MB) üretildi |
| Linux unpacked (arm64) | `electron-builder --dir -l` | ✅ |
| Linux AppImage (arm64 + x64) | `electron-builder --linux` | ✅ İkisi de üretildi (~128 MB) |
| Linux `.deb` | `electron-builder --linux deb` | ⚠️ Bozuk çıktı — `brew install dpkg` gerekiyor (bkz. bölüm 4) |

Wine kurulu değil ama gerekmedi: electron-builder NSIS için kendi wine/nsis
ikililerini indirip kullanıyor.

**Doğrulanmayanlar:**

* İmzalı + notarize edilmiş bir yapı üretilmedi — makinede yalnızca
  "Apple Development" sertifikası var, "Developer ID Application" yok.
  Notarization yolu bu yüzden uçtan uca denenemedi; kanca yalnızca "atlama"
  dalıyla test edildi.
* Tek örnek kilidi canlı olarak iki kopya açılarak denenmedi: ilk kopya sabit
  47100/47101 portlarını bağlayacağı ve o sırada başka testler çalıştığı için
  bilinçli olarak yapılmadı. Kod yolu derleme ve tip denetiminden temiz geçiyor.
* Windows kurulumu gerçek bir Windows makinesinde çalıştırılmadı (kısayollar,
  kaldırıcı davranışı). Linux paketleri gerçek bir Linux masaüstünde açılmadı.
