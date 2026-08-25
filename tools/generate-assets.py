#!/usr/bin/env python3
"""QuickShare uygulama ikonlarını, launcher varlıklarını ve bannerlarını üretir.

    python3 tools/generate-assets.py

Üretilenler (hepsi tools/brand.py'deki tek çizim kaynağından):

  build/                       electron-builder girdileri (icns / ico / png, DMG zemini)
  assets/tray/                 masaüstü tepsi ikonları (macOS template + renkli)
  public/                      web kabuğu favicon'ları
  mobile/ios/.../AppIcon.appiconset      iOS ikon seti (maskesiz tam kare)
  mobile/ios/.../LaunchLogo.imageset     iOS açılış logosu
  mobile/android/app/src/main/res/       mipmap + adaptive icon + splash
  assets/banners/              Play Store, GitHub sosyal önizleme, mağaza afişi
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from PIL import Image, ImageDraw, ImageFilter  # noqa: E402

from brand import (  # noqa: E402
    BG_DEEP,
    GREEN,
    single_arrow,
    GREEN_LIGHT,
    TEXT,
    TEXT_DIM,
    app_tile,
    brand_backdrop,
    circle_mask,
    glyph_layer,
    load_font,
    rounded_mask,
    transfer_glyph_mask,
)

ROOT = Path(__file__).resolve().parent.parent
IOS = ROOT / "mobile/ios/QuickShareMobile/Images.xcassets"
ANDROID_RES = ROOT / "mobile/android/app/src/main/res"

written: list[Path] = []


def save(img: Image.Image, path: Path, *, opaque: bool = False, bg=BG_DEEP) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    if opaque and img.mode == "RGBA":
        flat = Image.new("RGB", img.size, bg)
        flat.paste(img, mask=img.getchannel("A"))
        img = flat
    img.save(path)
    written.append(path)


def write_text(path: Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")
    written.append(path)


# ---------------------------------------------------------------- masaüstü
def build_desktop() -> None:
    # build/ .gitignore'da olduğu için masaüstü varlıkları assets/desktop
    # altında tutulur; electron-builder buildResources oraya bakar.
    build = ROOT / "assets/desktop"

    # macOS .icns — Big Sur ölçüleri: içerik 1024'lük tuvalin %80'i,
    # kalan pay sistemin gölge/hizalama payıdır.
    iconset = build / "icon.iconset"
    if iconset.exists():
        shutil.rmtree(iconset)
    master_mac = mac_canvas(1024)
    for pt in (16, 32, 128, 256, 512):
        save(master_mac.resize((pt, pt), Image.LANCZOS), iconset / f"icon_{pt}x{pt}.png")
        save(master_mac.resize((pt * 2, pt * 2), Image.LANCZOS), iconset / f"icon_{pt}x{pt}@2x.png")
    try:
        subprocess.run(["iconutil", "-c", "icns", str(iconset), "-o", str(build / "icon.icns")], check=True)
        written.append(build / "icon.icns")
        shutil.rmtree(iconset)  # ara ürün: yalnızca .icns saklanır
    except (subprocess.CalledProcessError, FileNotFoundError) as err:
        print(f"UYARI: icns üretilemedi ({err}); .iconset klasörü yerinde bırakıldı", file=sys.stderr)

    # Windows .ico — çoklu boyut tek dosyada; köşeler yuvarlak, maske yok.
    master_win = app_tile(1024, radius_ratio=0.18)
    ico_sizes = [(s, s) for s in (16, 24, 32, 48, 64, 128, 256)]
    ico_path = build / "icon.ico"
    ico_path.parent.mkdir(parents=True, exist_ok=True)
    master_win.save(ico_path, sizes=ico_sizes)
    written.append(ico_path)

    # Linux — electron-builder 512x512 png bekler.
    save(app_tile(512, radius_ratio=0.22), build / "icon.png")
    save(app_tile(1024, radius_ratio=0.22), build / "icon-1024.png")

    dmg_background(build)
    tray_icons()
    favicons()


def mac_canvas(size: int) -> Image.Image:
    """macOS ikon tuvali: içerik kenarlarda pay bırakır (Big Sur ölçüleri)."""
    content = round(size * 0.804)  # 1024 → 824
    tile = app_tile(content, radius_ratio=0.225)
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    # Yumuşak sistem gölgesi
    shadow = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    shadow.paste((0, 0, 0, 90), ((size - content) // 2, (size - content) // 2 + round(size * 0.012)), tile.getchannel("A"))
    canvas.alpha_composite(shadow.filter(ImageFilter.GaussianBlur(size * 0.016)))
    canvas.alpha_composite(tile, ((size - content) // 2, (size - content) // 2))
    return canvas


def dmg_background(build: Path) -> None:
    """DMG penceresi zemini. İkon konumları electron-builder ayarıyla eşleşir."""
    for scale, name in ((1, "dmg-background.png"), (2, "dmg-background@2x.png")):
        w, h = 540 * scale, 380 * scale
        img = brand_backdrop((w, h), glow_scale=0.9, dim=0.7).convert("RGBA")
        d = ImageDraw.Draw(img)
        title = load_font(round(26 * scale))
        hint = load_font(round(13 * scale), weight="Regular")
        d.text((w / 2, round(56 * scale)), "QuickShare", font=title, fill=TEXT, anchor="mm")
        d.text((w / 2, round(88 * scale)), "Kurmak için simgeyi Applications klasörüne sürükleyin",
               font=hint, fill=TEXT_DIM, anchor="mm")
        # İki yuvanın arasındaki ok: sürükleme yönünü gösterir.
        # Konumu electron-builder dmg.contents koordinatlarıyla hizalıdır
        # (uygulama x=150, Applications x=390, ikisi de y=235).
        arrow = single_arrow(round(84 * scale), GREEN)
        img.alpha_composite(arrow, (round(270 * scale) - arrow.width // 2, round(235 * scale) - arrow.height // 2))
        save(img, build / name, opaque=True)


def tray_icons() -> None:
    """Tepsi ikonları.

    macOS menü çubuğu 'template' bekler: yalnızca siyah + alfa; sistem
    açık/koyu temaya göre kendisi renklendirir. Windows/Linux'ta ise
    renkli glif kullanılır.
    """
    tray = ROOT / "assets/tray"
    for scale in (1, 2):
        px = 18 * scale  # macOS menü çubuğu için 18pt güvenli
        mask = transfer_glyph_mask(px)
        template = Image.new("RGBA", (px, px), (0, 0, 0, 0))
        template.putalpha(mask)
        save(template, tray / (f"trayTemplate@{scale}x.png" if scale > 1 else "trayTemplate.png"))

    for scale in (1, 2):
        px = 16 * scale
        colored = Image.new("RGBA", (px, px), (0, 0, 0, 0))
        colored.alpha_composite(glyph_layer(px))
        save(colored, tray / (f"tray@{scale}x.png" if scale > 1 else "tray.png"))


def favicons() -> None:
    public = ROOT / "public"
    save(app_tile(32, radius_ratio=0.22), public / "favicon-32.png")
    save(app_tile(180, radius_ratio=0.22), public / "apple-touch-icon.png")
    save(app_tile(512, radius_ratio=0.22), public / "icon-512.png")
    ico = public / "favicon.ico"
    app_tile(256, radius_ratio=0.18).save(ico, sizes=[(16, 16), (32, 32), (48, 48)])
    written.append(ico)


# --------------------------------------------------------------------- iOS
IOS_ICONS = [
    ("iphone", "20x20", "2x", 40), ("iphone", "20x20", "3x", 60),
    ("iphone", "29x29", "2x", 58), ("iphone", "29x29", "3x", 87),
    ("iphone", "40x40", "2x", 80), ("iphone", "40x40", "3x", 120),
    ("iphone", "60x60", "2x", 120), ("iphone", "60x60", "3x", 180),
    ("ipad", "20x20", "1x", 20), ("ipad", "20x20", "2x", 40),
    ("ipad", "29x29", "1x", 29), ("ipad", "29x29", "2x", 58),
    ("ipad", "40x40", "1x", 40), ("ipad", "40x40", "2x", 80),
    ("ipad", "76x76", "1x", 76), ("ipad", "76x76", "2x", 152),
    ("ipad", "83.5x83.5", "2x", 167),
    ("ios-marketing", "1024x1024", "1x", 1024),
]


def build_ios() -> None:
    appicon = IOS / "AppIcon.appiconset"
    for f in appicon.glob("*.png"):
        f.unlink()

    images = []
    # iOS ikonları TAM KARE ve ALFASIZ olmalı: köşe yuvarlamayı ve maskeyi
    # sistem kendisi uygular, alfa kanalı olan ikon App Store'da reddedilir.
    master = app_tile(1024, radius_ratio=None, rim=False)
    for idiom, size, scale, px in IOS_ICONS:
        name = f"icon-{px}.png"
        save(master.resize((px, px), Image.LANCZOS), appicon / name, opaque=True)
        images.append({"filename": name, "idiom": idiom, "scale": scale, "size": size})
    write_text(appicon / "Contents.json",
               json.dumps({"images": images, "info": {"author": "quickshare", "version": 1}}, indent=2) + "\n")

    # Açılış ekranı logosu (şeffaf glif + marka rengi)
    launch = IOS / "LaunchLogo.imageset"
    for f in launch.glob("*.png"):
        f.unlink()
    entries = []
    for scale in (1, 2, 3):
        px = 132 * scale
        name = f"launch-logo@{scale}x.png" if scale > 1 else "launch-logo.png"
        save(glyph_layer(px), launch / name)
        entries.append({"filename": name, "idiom": "universal", "scale": f"{scale}x"})
    write_text(launch / "Contents.json",
               json.dumps({"images": entries, "info": {"author": "quickshare", "version": 1}}, indent=2) + "\n")

    # Açılış ekranı arka plan rengi (asset katalogu rengi)
    colorset = IOS / "LaunchBackground.colorset"
    write_text(colorset / "Contents.json", json.dumps({
        "colors": [{
            "idiom": "universal",
            "color": {"color-space": "srgb", "components": {
                "red": f"0x{BG_DEEP[0]:02X}", "green": f"0x{BG_DEEP[1]:02X}",
                "blue": f"0x{BG_DEEP[2]:02X}", "alpha": "1.000"}},
        }],
        "info": {"author": "quickshare", "version": 1},
    }, indent=2) + "\n")


# ----------------------------------------------------------------- Android
ANDROID_DENSITIES = {"mdpi": 1, "hdpi": 1.5, "xhdpi": 2, "xxhdpi": 3, "xxxhdpi": 4}


def build_android() -> None:
    # Klasik launcher ikonları (Android 7 ve altı)
    for density, factor in ANDROID_DENSITIES.items():
        px = round(48 * factor)
        save(app_tile(px, radius_ratio=0.22), ANDROID_RES / f"mipmap-{density}/ic_launcher.png", opaque=False)
        round_icon = app_tile(px, radius_ratio=None, rim=False)
        round_icon.putalpha(circle_mask(px))
        save(round_icon, ANDROID_RES / f"mipmap-{density}/ic_launcher_round.png")

    # Adaptive icon katmanları: 108dp tuval, glif merkezdeki 66dp güvenli
    # alana sığmalı (launcher tuvali kırpar ve animasyonla kaydırır).
    safe_ratio = 66 / 108
    for density, factor in ANDROID_DENSITIES.items():
        px = round(108 * factor)
        # Arka plan: markanın aurora zemini, tuvalin tamamı
        save(brand_backdrop((px, px)).convert("RGBA"),
             ANDROID_RES / f"mipmap-{density}/ic_launcher_background.png", opaque=True)
        # Ön plan: glif güvenli alanın %92'sini kaplar
        fg = Image.new("RGBA", (px, px), (0, 0, 0, 0))
        g = round(px * safe_ratio * 0.92)
        fg.alpha_composite(glyph_layer(g), ((px - g) // 2, (px - g) // 2))
        save(fg, ANDROID_RES / f"mipmap-{density}/ic_launcher_foreground.png")
        # Tek renk katman: Android 13+ temalı ikonlar
        mono = Image.new("RGBA", (px, px), (0, 0, 0, 0))
        mask = transfer_glyph_mask(g)
        patch = Image.new("RGBA", (g, g), (255, 255, 255, 0))
        patch.putalpha(mask)
        mono.alpha_composite(patch, ((px - g) // 2, (px - g) // 2))
        save(mono, ANDROID_RES / f"mipmap-{density}/ic_launcher_monochrome.png")

    anydpi = ANDROID_RES / "mipmap-anydpi-v26"
    adaptive = (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n'
        '    <background android:drawable="@mipmap/ic_launcher_background" />\n'
        '    <foreground android:drawable="@mipmap/ic_launcher_foreground" />\n'
        '    <monochrome android:drawable="@mipmap/ic_launcher_monochrome" />\n'
        '</adaptive-icon>\n'
    )
    write_text(anydpi / "ic_launcher.xml", adaptive)
    write_text(anydpi / "ic_launcher_round.xml", adaptive)

    # Play Store listeleme ikonu: 512x512, alfasız
    save(app_tile(512, radius_ratio=None, rim=False),
         ROOT / "assets/store/ic_launcher-playstore.png", opaque=True)

    # Soğuk açılışta beyaz ekran yerine marka zemini + logo
    for density, factor in ANDROID_DENSITIES.items():
        px = round(96 * factor)
        save(glyph_layer(px), ANDROID_RES / f"drawable-{density}/splash_logo.png")
    write_text(ANDROID_RES / "drawable/splash_screen.xml",
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<!-- Soğuk açılış penceresi: RN ilk kareyi çizene kadar görünür. -->\n'
        '<layer-list xmlns:android="http://schemas.android.com/apk/res/android">\n'
        '    <item android:drawable="@color/brand_background" />\n'
        '    <item android:gravity="center">\n'
        '        <bitmap android:src="@drawable/splash_logo" android:gravity="center" />\n'
        '    </item>\n'
        '</layer-list>\n')
    write_text(ANDROID_RES / "values/colors.xml",
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<resources>\n'
        f'    <color name="brand_background">#{BG_DEEP[0]:02X}{BG_DEEP[1]:02X}{BG_DEEP[2]:02X}</color>\n'
        f'    <color name="brand_green">#{GREEN[0]:02X}{GREEN[1]:02X}{GREEN[2]:02X}</color>\n'
        '</resources>\n')


# --------------------------------------------------------------- bannerlar
def build_banners() -> None:
    banners = ROOT / "assets/banners"
    _banner(banners / "github-social.png", 1280, 640, subtitle="Aynı ağdaki cihazlar arasında hızlı dosya aktarımı",
            platforms="macOS · Windows · Linux · iOS · Android")
    _banner(banners / "play-feature-graphic.png", 1024, 500,
            subtitle="Telefonunuzla bilgisayarınız arasında GB'larca dosyayı saniyeler içinde taşıyın",
            platforms=None, opaque=True)
    _banner(banners / "readme-banner.png", 1600, 400, subtitle="LAN üzerinden uçtan uca dosya ve klasör aktarımı",
            platforms=None, compact=True)


def _banner(path: Path, w: int, h: int, subtitle: str, platforms: str | None, *,
            opaque: bool = False, compact: bool = False) -> None:
    img = brand_backdrop((w, h), glow_scale=0.85, dim=0.62).convert("RGBA")
    d = ImageDraw.Draw(img)

    icon_px = round(h * (0.34 if compact else 0.30))
    title_px = round(h * (0.15 if compact else 0.13))
    sub_px = round(h * (0.062 if compact else 0.055))

    title_font = load_font(title_px)
    sub_font = load_font(sub_px, weight="Regular")

    icon = app_tile(icon_px, radius_ratio=0.225)
    gap = round(icon_px * 0.34)
    title = "QuickShare"
    title_w = d.textlength(title, font=title_font)
    block_w = icon_px + gap + title_w
    x = (w - block_w) / 2
    cy = h * (0.44 if not compact else 0.42)

    # İkonun altına yumuşak gölge: yeşil zemin üzerinde kare kaybolmasın.
    shadow = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    shadow.paste((0, 0, 0, 150), (round(x), round(cy - icon_px / 2 + icon_px * 0.05)), icon.getchannel("A"))
    img.alpha_composite(shadow.filter(ImageFilter.GaussianBlur(icon_px * 0.09)))
    img.alpha_composite(icon, (round(x), round(cy - icon_px / 2)))
    d.text((x + icon_px + gap, cy), title, font=title_font, fill=TEXT, anchor="lm")

    d.text((w / 2, cy + icon_px * 0.78), subtitle, font=sub_font, fill=TEXT_DIM, anchor="mm")
    if platforms:
        chip_font = load_font(round(sub_px * 0.86), weight="Regular")
        d.text((w / 2, cy + icon_px * 1.18), platforms, font=chip_font, fill=GREEN_LIGHT, anchor="mm")

    save(img, path, opaque=opaque)


def main() -> None:
    build_desktop()
    build_ios()
    build_android()
    build_banners()
    print(f"{len(written)} dosya üretildi:")
    for p in sorted(written):
        print("  ", p.relative_to(ROOT))


if __name__ == "__main__":
    main()
