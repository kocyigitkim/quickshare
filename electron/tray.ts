// System tray icon + a small frameless popover window showing active
// connections and transfers (electron.Menu can't render progress bars, so
// this is a real BrowserWindow positioned under the tray icon instead).

import { Tray, BrowserWindow, nativeImage, screen, type NativeImage } from 'electron'
import { deflateSync, crc32 } from 'node:zlib'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const PANEL_WIDTH = 320
const PANEL_HEIGHT = 420

export function createTray(isDev: boolean): Tray {
  const tray = new Tray(buildTrayIcon())
  tray.setToolTip('QuickShare')

  let panel: BrowserWindow | null = null

  const closePanel = () => {
    panel?.hide()
  }

  const openPanel = () => {
    if (!panel) panel = createPanelWindow(isDev)
    const trayBounds = tray.getBounds()
    const display = screen.getDisplayNearestPoint({ x: trayBounds.x, y: trayBounds.y })
    const x = Math.min(trayBounds.x, display.workArea.x + display.workArea.width - PANEL_WIDTH - 8)
    const y = process.platform === 'darwin' ? trayBounds.y + trayBounds.height + 4 : trayBounds.y - PANEL_HEIGHT - 4
    panel.setPosition(Math.round(x), Math.round(y))
    panel.show()
    panel.focus()
  }

  tray.on('click', () => {
    if (panel?.isVisible()) closePanel()
    else openPanel()
  })

  return tray
}

function createPanelWindow(isDev: boolean): BrowserWindow {
  const panel = new BrowserWindow({
    width: PANEL_WIDTH,
    height: PANEL_HEIGHT,
    show: false,
    frame: false,
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  panel.on('blur', () => panel.hide())

  // Ana pencereyle aynı gezinti kilidi: panel de uzak içerik yükleyemez.
  panel.webContents.on('will-navigate', (event, url) => {
    if (isDev && url.startsWith(process.env.QUICKSHARE_VITE_URL ?? 'http://localhost:5183')) return
    event.preventDefault()
  })
  panel.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))

  if (isDev) {
    panel.loadURL(`${process.env.QUICKSHARE_VITE_URL ?? 'http://localhost:5183'}?view=tray`)
  } else {
    panel.loadFile(join(__dirname, '..', '..', 'dist', 'index.html'), { search: 'view=tray' })
  }
  return panel
}

/** A small monochrome filled-circle template PNG, built at runtime (no icon asset needed). */
/**
 * Menü çubuğu / tepsi ikonu.
 *
 * macOS'ta "template" görüntü kullanılır: yalnızca siyah + alfa içerir ve
 * sistem açık/koyu menü çubuğuna göre kendisi renklendirir. Windows ve
 * Linux'ta böyle bir mekanizma yok, oradaki tepsi zemini koyu olduğu için
 * renkli glif kullanılır.
 *
 * Varlıklar assets/tray altında; yol hem geliştirmede hem paketlenmiş
 * uygulamada aynı çünkü ikisinde de dist-electron/electron/ iki seviye
 * altında uygulama kökü yer alır.
 */
function buildTrayIcon(): NativeImage {
  const dir = join(__dirname, '..', '..', 'assets', 'tray')
  const base = process.platform === 'darwin' ? 'trayTemplate' : 'tray'
  const image = nativeImage.createFromPath(join(dir, `${base}.png`))
  if (image.isEmpty()) {
    // Varlık bulunamazsa tepsi tamamen görünmez olmasın.
    return buildFallbackDotIcon()
  }
  const retina = nativeImage.createFromPath(join(dir, `${base}@2x.png`))
  if (!retina.isEmpty()) image.addRepresentation({ scaleFactor: 2, buffer: retina.toPNG() })
  if (process.platform === 'darwin') image.setTemplateImage(true)
  return image
}

/** Varlık yüklenemezse kullanılan asgari yedek: tek renkli nokta. */
function buildFallbackDotIcon(): NativeImage {
  const size = 18
  const cx = size / 2
  const cy = size / 2
  const radius = 5
  const raw = Buffer.alloc(size * (1 + size * 4))
  for (let y = 0; y < size; y++) {
    const rowStart = y * (1 + size * 4)
    raw[rowStart] = 0 // filter: none
    for (let x = 0; x < size; x++) {
      const inside = (x - cx + 0.5) ** 2 + (y - cy + 0.5) ** 2 <= radius * radius
      const off = rowStart + 1 + x * 4
      raw[off] = 0
      raw[off + 1] = 0
      raw[off + 2] = 0
      raw[off + 3] = inside ? 255 : 0
    }
  }
  const png = encodePng(size, size, raw)
  const image = nativeImage.createFromBuffer(png)
  image.setTemplateImage(true)
  return image
}

function encodePng(width: number, height: number, rawScanlines: Buffer): Buffer {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const ihdrData = Buffer.alloc(13)
  ihdrData.writeUInt32BE(width, 0)
  ihdrData.writeUInt32BE(height, 4)
  ihdrData[8] = 8 // bit depth
  ihdrData[9] = 6 // color type: RGBA
  ihdrData[10] = 0
  ihdrData[11] = 0
  ihdrData[12] = 0
  const ihdr = chunk('IHDR', ihdrData)
  const idat = chunk('IDAT', deflateSync(rawScanlines))
  const iend = chunk('IEND', Buffer.alloc(0))
  return Buffer.concat([signature, ihdr, idat, iend])
}

function chunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii')
  const lenBuf = Buffer.alloc(4)
  lenBuf.writeUInt32BE(data.length, 0)
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf])
}
