# QuickShare marka varlıkları

Bütün ikonlar ve bannerlar **tek bir kaynaktan** üretilir: `tools/brand.py`
içindeki parametrik çizim. Depoda elle yerleştirilmiş, kaynağı bilinmeyen
ikili görsel yoktur.

```bash
npm run assets      # = python3 tools/generate-assets.py
```

Gereksinim: Python 3 + Pillow (`pip3 install Pillow`) ve macOS'ta `iconutil`
(`.icns` üretimi için; yoksa `.iconset` klasörü bırakılır ve uyarı verilir).

## Kimlik

| | |
|---|---|
| Sembol | Karşılıklı iki aktarım oku — çift yönlü, eşler arası akış |
| Zemin | Aurora: `#080B10` üzerinde yeşil (`#34D399`) ve mor (`#8F7FF0`) parıltı |
| Glif | `#D6FCE2 → #5CE08A` dikey degrade |
| Kaynak palet | `src/index.css` ve `mobile/src/theme.ts` ile birebir aynı |

Sembol 16 piksele kadar okunaklıdır; gövdeler kalın, ok başları belirgin ve
iki ok arasındaki boşluk geniş tutulmuştur.

## Üretilen varlıklar

### Masaüstü (Electron)

| Dosya | Kullanım |
|-------|----------|
| `assets/desktop/icon.icns` | macOS uygulama ikonu. Big Sur ölçüleri: içerik 1024'lük tuvalin %80'i, kalan pay sistem gölgesi için |
| `assets/desktop/icon.ico` | Windows (16/24/32/48/64/128/256 tek dosyada), NSIS kurulum ve kaldırma ikonu |
| `assets/desktop/icon.png` | Linux (512) — AppImage/deb ve çalışma zamanı pencere ikonu |
| `assets/desktop/dmg-background.png` (+`@2x`) | DMG penceresi zemini; ok, `dmg.contents` koordinatlarıyla hizalı |
| `assets/tray/trayTemplate.png` (+`@2x`) | macOS menü çubuğu — **template**: yalnızca siyah + alfa, sistem açık/koyu temaya göre renklendirir |
| `assets/tray/tray.png` (+`@2x`) | Windows/Linux tepsi — renkli glif |
| `public/favicon.ico`, `favicon-32.png`, `apple-touch-icon.png`, `icon-512.png` | Renderer sekmesi |

`build/` `.gitignore`'da olduğu için electron-builder'ın `buildResources`
dizini `assets/desktop` olarak ayarlanmıştır.

### iOS

| Yol | Not |
|-----|-----|
| `Images.xcassets/AppIcon.appiconset` | iPhone + iPad + 1024 pazarlama, 18 boyut. **Alfa kanalı yok ve köşeler yuvarlanmamış** — maskeyi sistem uygular, alfa içeren ikon App Store'da reddedilir |
| `Images.xcassets/LaunchLogo.imageset` | Açılış ekranı glifi (@1x/@2x/@3x) |
| `Images.xcassets/LaunchBackground.colorset` | Açılış zemini `#080B10` |
| `LaunchScreen.storyboard` | Marka zemini + ortalanmış logo + "QuickShare" |
| `Info.plist` | `CFBundleDisplayName = QuickShare`, `UIUserInterfaceStyle = Dark` |

### Android

| Yol | Not |
|-----|-----|
| `mipmap-*/ic_launcher.png` | Klasik launcher ikonu (Android 7 ve altı), 48–192 px |
| `mipmap-*/ic_launcher_round.png` | Dairesel varyant |
| `mipmap-*/ic_launcher_{background,foreground}.png` | Adaptive icon katmanları, 108dp tuval (108–432 px). Glif merkezdeki **66dp güvenli alana** sığar; launcher kenarları kırpar |
| `mipmap-*/ic_launcher_monochrome.png` | Android 13+ temalı ikon katmanı |
| `mipmap-anydpi-v26/ic_launcher{,_round}.xml` | Adaptive icon tanımı (background + foreground + monochrome) |
| `drawable/splash_screen.xml` + `drawable-*/splash_logo.png` | Soğuk açılış penceresi |
| `values/colors.xml` | `brand_background`, `brand_green` |
| `assets/store/ic_launcher-playstore.png` | Play Store listeleme ikonu, 512×512, alfasız |

**Soğuk açılış:** `MainActivity` `AppTheme.Launch` teması ile başlar (marka
zemini + logo), `onCreate` içinde `setTheme(R.style.AppTheme)` ile normal
temaya döner. Bu adım olmadan splash çizimi uygulamanın arkasında asılı
kalır ve saydam bölgelerden görünür.

### Bannerlar

| Dosya | Boyut | Kullanım |
|-------|-------|----------|
| `assets/banners/github-social.png` | 1280×640 | GitHub sosyal önizleme (Settings → Social preview) |
| `assets/banners/play-feature-graphic.png` | 1024×500 | Play Store öne çıkan görsel (alfasız — Play zorunlu kılar) |
| `assets/banners/readme-banner.png` | 1600×400 | README / doküman başlığı |

## Değiştirmek

Sembolü ya da paleti değiştirmek için yalnızca `tools/brand.py` düzenlenir
(`transfer_glyph_mask`, `brand_backdrop`, palet sabitleri) ve
`npm run assets` çalıştırılır — 90'dan fazla varlık yeniden üretilir.
`tools/generate-assets.py` ise yalnızca hangi platformun hangi boyutu
istediğini bilir.
