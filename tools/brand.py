"""QuickShare marka kimliği: ikon ve banner çizimlerinin tek kaynağı.

Tüm görseller burada parametrik olarak çizilir; hiçbir yerde elle
yerleştirilmiş ikili dosya yoktur. Boyut değişirse yeniden üretmek yeter:

    python3 tools/generate-assets.py

Renkler src/index.css ve mobile/src/theme.ts ile aynı paletten gelir.
"""

from __future__ import annotations

from PIL import Image, ImageDraw, ImageFilter, ImageFont

# --- Palet (src/index.css / mobile/src/theme.ts ile aynı) -------------------
BG_DEEP = (8, 11, 16)        # #080B10
BG_TILE_TOP = (13, 24, 20)   # yeşile çalan üst
BG_TILE_BOTTOM = (8, 10, 16)
GREEN_LIGHT = (167, 243, 192)  # #A7F3C0
GREEN = (92, 224, 138)         # #5CE08A
GREEN_BASE = (52, 211, 153)    # #34D399
VIOLET = (143, 127, 240)       # #8F7FF0
TEXT = (244, 247, 246)         # #F4F7F6
TEXT_DIM = (169, 179, 182)     # #A9B3B6

SS = 4  # süper örnekleme çarpanı: kenarlar kırılmasın

FONT_CANDIDATES = [
    ("/System/Library/Fonts/SFNS.ttf", "Bold"),
    ("/System/Library/Fonts/Supplemental/Arial Bold.ttf", None),
    ("/System/Library/Fonts/Helvetica.ttc", None),
]


def load_font(size: int, weight: str = "Bold") -> ImageFont.FreeTypeFont:
    for path, variation in FONT_CANDIDATES:
        try:
            font = ImageFont.truetype(path, size)
        except OSError:
            continue
        if variation:
            try:
                font.set_variation_by_name(weight if weight else variation)
            except Exception:
                pass  # değişken font desteği yoksa normal ağırlıkla devam
        return font
    return ImageFont.load_default()


def linear_gradient(size: tuple[int, int], top: tuple, bottom: tuple, horizontal: bool = False) -> Image.Image:
    """İki renk arasında düz geçişli bir RGB görüntü."""
    w, h = size
    steps = w if horizontal else h
    strip = Image.new("RGB", (steps, 1))
    px = strip.load()
    for i in range(steps):
        t = i / max(1, steps - 1)
        px[i, 0] = tuple(round(top[c] + (bottom[c] - top[c]) * t) for c in range(3))
    strip = strip.resize((w, 1) if horizontal else (1, h), Image.LANCZOS)
    return strip.resize((w, h), Image.NEAREST)


_FALLOFF_CACHE: dict[int, Image.Image] = {}


def _falloff(resolution: int = 320) -> Image.Image:
    """Merkezde 255, yarıçapta tam 0 olan yumuşak radyal maske.

    Pillow'un radial_gradient'i karenin köşesinde doyar; onu kırpmak
    parıltının kenarında görünür kare dikişler bırakır. Bunun yerine
    yarıçapta tam sıfıra inen kendi sönümlememizi üretiyoruz.
    """
    cached = _FALLOFF_CACHE.get(resolution)
    if cached is not None:
        return cached
    img = Image.new("L", (resolution, resolution), 0)
    px = img.load()
    half = (resolution - 1) / 2
    for y in range(resolution):
        dy = (y - half) / half
        for x in range(resolution):
            dx = (x - half) / half
            d2 = dx * dx + dy * dy
            if d2 >= 1.0:
                continue
            # (1 - d²)² : merkeze yakın geniş, kenarda türevi de sıfır
            v = (1.0 - d2) ** 2
            px[x, y] = int(v * 255)
    _FALLOFF_CACHE[resolution] = img
    return img


def radial_glow(size: tuple[int, int], center: tuple[float, float], radius: float, color: tuple, strength: float) -> Image.Image:
    """Merkezden dışa sönümlenen renkli parıltı katmanı (RGBA)."""
    w, h = size
    diameter = max(2, int(radius * 2))
    grad = _falloff().resize((diameter, diameter), Image.LANCZOS)
    grad = grad.point(lambda v: int(v * strength))
    layer = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    tile = Image.new("RGBA", grad.size, color + (0,))
    tile.putalpha(grad)
    layer.alpha_composite(tile, (int(center[0] * w - radius), int(center[1] * h - radius)))
    return layer


def transfer_glyph_mask(size: int, weight: float = 1.0) -> Image.Image:
    """Karşılıklı iki aktarım oku — maske (L). Şeffaf zeminde beyaz glif.

    16 pikselde bile okunabilmesi için gövdeler kalın, aralık geniş ve
    ok başları belirgin tutulur.
    """
    s = size * SS
    mask = Image.new("L", (s, s), 0)
    d = ImageDraw.Draw(mask)

    bar = 0.108 * s          # gövde kalınlığı
    head_w = 0.150 * s       # ok başı genişliği
    head_h = 0.290 * s       # ok başı yüksekliği
    x0, x1 = 0.215 * s, 0.785 * s
    gap = 0.150 * s          # iki ok arasındaki boşluk
    cy_top = s / 2 - gap / 2 - bar / 2
    cy_bottom = s / 2 + gap / 2 + bar / 2
    r = bar / 2

    def arrow(cy: float, pointing_right: bool) -> None:
        if pointing_right:
            shaft_a, shaft_b = x0, x1 - head_w * 0.55
            tip = x1
            base = tip - head_w
        else:
            shaft_a, shaft_b = x0 + head_w * 0.55, x1
            tip = x0
            base = tip + head_w
        d.rounded_rectangle([shaft_a, cy - r, shaft_b, cy + r], radius=r, fill=255)
        d.polygon([(tip, cy), (base, cy - head_h / 2), (base, cy + head_h / 2)], fill=255)

    arrow(cy_top, pointing_right=True)
    arrow(cy_bottom, pointing_right=False)

    if weight != 1.0:  # ince/kalın varyant gerekirse
        mask = mask.filter(ImageFilter.MaxFilter(3) if weight > 1 else ImageFilter.MinFilter(3))
    return mask.resize((size, size), Image.LANCZOS)


def single_arrow_mask(size: int) -> Image.Image:
    """Tek yönlü sağa ok (L maskesi) — DMG'de sürükleme yönünü gösterir."""
    s = size * SS
    mask = Image.new("L", (s, round(s * 0.46)), 0)
    d = ImageDraw.Draw(mask)
    h = mask.height
    cy = h / 2
    bar = h * 0.34
    r = bar / 2
    head_w = s * 0.30
    head_h = h * 0.92
    d.rounded_rectangle([0, cy - r, s - head_w * 0.55, cy + r], radius=r, fill=255)
    d.polygon([(s, cy), (s - head_w, cy - head_h / 2), (s - head_w, cy + head_h / 2)], fill=255)
    return mask.resize((size, round(size * 0.46)), Image.LANCZOS)


def single_arrow(size: int, color: tuple = GREEN) -> Image.Image:
    mask = single_arrow_mask(size)
    img = Image.new("RGBA", mask.size, color + (0,))
    img.putalpha(mask)
    return img


def brand_backdrop(size: tuple[int, int], glow_scale: float = 1.0, dim: float = 1.0) -> Image.Image:
    """Koyu aurora zemin: yeşil ve mor parıltılı marka arka planı (RGB).

    `dim` < 1 zemini koyulaştırır; geniş bannerlarda üstteki ikonun zemine
    karışmaması için kullanılır.
    """
    w, h = size
    base = linear_gradient((w, h), BG_TILE_TOP, BG_TILE_BOTTOM).convert("RGBA")
    span = max(w, h)
    base.alpha_composite(radial_glow((w, h), (0.22, 0.16), span * 0.78 * glow_scale, GREEN_BASE, 0.46))
    base.alpha_composite(radial_glow((w, h), (0.16, 0.10), span * 0.42 * glow_scale, GREEN_LIGHT, 0.22))
    base.alpha_composite(radial_glow((w, h), (0.88, 0.90), span * 0.70 * glow_scale, VIOLET, 0.34))
    out = base.convert("RGB")
    if dim != 1.0:
        out = out.point(lambda v: int(v * dim))
    return out


def glyph_layer(size: int, inset: float = 0.0) -> Image.Image:
    """Yeşil degradeli aktarım glifi (RGBA, şeffaf zemin)."""
    inner = max(1, int(size * (1 - inset * 2)))
    mask = transfer_glyph_mask(inner)
    grad = linear_gradient((inner, inner), (214, 252, 226), GREEN).convert("RGBA")
    grad.putalpha(mask)
    if inset <= 0:
        return grad
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    off = (size - inner) // 2
    out.alpha_composite(grad, (off, off))
    return out


def rounded_mask(size: tuple[int, int], radius: float) -> Image.Image:
    w, h = size
    m = Image.new("L", (w * SS, h * SS), 0)
    ImageDraw.Draw(m).rounded_rectangle([0, 0, w * SS - 1, h * SS - 1], radius=radius * SS, fill=255)
    return m.resize((w, h), Image.LANCZOS)


def circle_mask(size: int) -> Image.Image:
    m = Image.new("L", (size * SS, size * SS), 0)
    ImageDraw.Draw(m).ellipse([0, 0, size * SS - 1, size * SS - 1], fill=255)
    return m.resize((size, size), Image.LANCZOS)


def app_tile(size: int, radius_ratio: float | None = 0.225, glyph_scale: float = 0.62, rim: bool = True) -> Image.Image:
    """Uygulama ikonunun ana karesi.

    radius_ratio None ise köşeler yuvarlanmaz (iOS ve Play Store kendi
    maskesini uygular; oraya tam kare gönderilir).
    """
    tile = brand_backdrop((size, size)).convert("RGBA")

    if rim:  # üst kenarda ince cam parlaması
        rim_layer = Image.new("RGBA", (size, size), (0, 0, 0, 0))
        rd = ImageDraw.Draw(rim_layer)
        pad = max(1, round(size * 0.012))
        rr = (radius_ratio or 0.0) * size
        rd.rounded_rectangle(
            [pad, pad, size - pad - 1, size - pad - 1],
            radius=max(0, rr - pad),
            outline=(255, 255, 255, 26),
            width=max(1, round(size * 0.006)),
        )
        tile.alpha_composite(rim_layer)

    glyph_size = round(size * glyph_scale)
    glyph = glyph_layer(glyph_size)
    # Glifin altına yumuşak bir ışık: koyu zeminde derinlik hissi.
    halo = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    halo.alpha_composite(glyph, ((size - glyph_size) // 2, (size - glyph_size) // 2))
    halo = halo.filter(ImageFilter.GaussianBlur(size * 0.035))
    halo.putalpha(halo.getchannel("A").point(lambda v: int(v * 0.55)))
    tile.alpha_composite(halo)
    tile.alpha_composite(glyph, ((size - glyph_size) // 2, (size - glyph_size) // 2))

    if radius_ratio is None:
        return tile
    tile.putalpha(rounded_mask((size, size), size * radius_ratio))
    return tile
