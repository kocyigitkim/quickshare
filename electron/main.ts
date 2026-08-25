import { app, BrowserWindow, dialog, ipcMain, session, shell, type Tray } from 'electron'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ConflictPolicy, TRANSFER_CONSTANTS, type ReceiveSettings } from '../shared/types.js'
import { log, logRoot } from '../shared/logger.js'
import { setupLogging, currentLogFile } from './logSink.js'
import { DiscoveryService } from './discovery.js'
import { PairingManager } from './pairing.js'
import { listApplications } from './apps.js'
import { createTray } from './tray.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const isDev = !app.isPackaged

// Lets two instances run on the same machine for local testing, e.g.:
//   QUICKSHARE_PORT_BASE=48100 QUICKSHARE_USER_DATA=/tmp/qs-b electron .
if (process.env.QUICKSHARE_PORT_BASE) {
  const base = Number(process.env.QUICKSHARE_PORT_BASE)
  TRANSFER_CONSTANTS.controlPort = base
  TRANSFER_CONSTANTS.autoReconnectPort = base + 1
}
if (process.env.QUICKSHARE_USER_DATA) {
  app.setPath('userData', process.env.QUICKSHARE_USER_DATA)
}

// Windows'ta bildirimlerin ve görev çubuğu gruplamasının doğru uygulamaya
// bağlanması için AppUserModelID, build.appId ile aynı olmalı.
app.setAppUserModelId('com.muhammet.quickshare')

/**
 * Tek örnek kilidi.
 *
 * Kontrol portu (47100), otomatik yeniden bağlanma portu (47101) ve veri
 * kanalları (47110-47113) SABİT. İkinci bir kopya açılırsa bu portları
 * bind edemez ve sessizce çalışmaz duruma düşer; kullanıcı ise iki pencere
 * görür. Bu yüzden ikinci kopya hemen çıkar, ilk kopyanın penceresi öne gelir.
 *
 * QUICKSHARE_PORT_BASE / QUICKSHARE_USER_DATA verilmişse bu bilinçli olarak
 * ikinci bir örnek çalıştırma isteğidir (E2E testleri ve yerel iki-uçlu
 * deneme) — kilit uygulanmaz.
 */
const wantsSecondInstance = Boolean(process.env.QUICKSHARE_PORT_BASE || process.env.QUICKSHARE_USER_DATA)
if (!wantsSecondInstance && !app.requestSingleInstanceLock()) {
  app.quit()
  process.exit(0)
}

let pairing: PairingManager
let discovery: DiscoveryService
let mainWindow: BrowserWindow | null = null
// Modül seviyesinde tutulur: yerel değişkende bırakılırsa Tray çöp toplanır ve
// tepsi ikonu bir süre sonra kendiliğinden kaybolur (bilinen Electron tuzağı).
const trayRefs: Tray[] = []

function broadcast(channel: string, ...args: unknown[]): void {
  for (const win of BrowserWindow.getAllWindows()) win.webContents.send(channel, ...args)
}

/** Windows ve Linux pencere/görev çubuğu ikonu (macOS ikonu .app paketinden gelir). */
function windowIcon(): string | undefined {
  if (process.platform === 'darwin') return undefined
  return join(__dirname, '..', '..', 'assets', 'desktop', 'icon.png')
}

/**
 * Derinlemesine savunma: renderer yalnızca kendi paketlediğimiz varlıkları
 * yükleyebilsin.
 *
 * - CSP yalnızca ÜRETİMDE uygulanır; geliştirmede Vite HMR inline script ve
 *   ws:// bağlantısı kullanır, katı politika dev sunucusunu bozar.
 * - Gezinti ve yeni pencere her iki modda da kilitlenir: renderer'da bir XSS
 *   olsa bile uzak bir sayfaya gidip Electron bağlamını kullanamaz.
 */
function hardenSession(): void {
  if (!isDev) {
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
              "img-src 'self' data:; font-src 'self' data:; connect-src 'none'; " +
              "object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
          ],
        },
      })
    })
  }
  // İzin isteklerinin tamamı reddedilir: uygulama kamera/mikrofon/konum/
  // bildirim gibi hiçbir web API iznine ihtiyaç duymuyor.
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    log('app').warn('permission.denied', { permission })
    callback(false)
  })
}

/** Pencereyi uygulama dışına gitmeye ve yeni pencere açmaya karşı kilitler. */
function lockNavigation(win: BrowserWindow): void {
  win.webContents.on('will-navigate', (event, url) => {
    const allowed = isDev && url.startsWith(process.env.QUICKSHARE_VITE_URL ?? 'http://localhost:5183')
    if (allowed) return
    event.preventDefault()
    log('app').warn('navigation.blocked', { url })
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    // Dış bağlantılar varsa kullanıcının kendi tarayıcısında açılır,
    // asla Electron bağlamında değil.
    log('app').info('externalOpen', { url })
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-attach-webview', (event) => {
    event.preventDefault() // webview hiç kullanılmıyor
  })
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 760,
    height: 600,
    minWidth: 560,
    minHeight: 420,
    backgroundColor: '#080b10',
    icon: windowIcon(),
    title: 'QuickShare',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : undefined,
    trafficLightPosition: process.platform === 'darwin' ? { x: 16, y: 16 } : undefined,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  })

  lockNavigation(mainWindow)

  if (isDev) {
    mainWindow.loadURL(process.env.QUICKSHARE_VITE_URL ?? 'http://localhost:5183')
  } else {
    mainWindow.loadFile(join(__dirname, '..', '..', 'dist', 'index.html'))
  }
}

function registerIpcHandlers(): void {
  ipcMain.handle('listTrustedPeers', () => pairing.listTrustedPeers())
  ipcMain.handle('forgetTrustedPeer', (_e, peerId: string) => pairing.forgetTrustedPeer(peerId))
  ipcMain.handle('listSessions', () => pairing.listSessions())

  ipcMain.handle('pickFiles', async () => {
    if (!mainWindow) return []
    const result = await dialog.showOpenDialog(mainWindow, { properties: ['openFile', 'openDirectory', 'multiSelections'] })
    return result.canceled ? [] : result.filePaths
  })

  ipcMain.handle(
    'startTransfer',
    (_e, params: { targetIdentityId: string; paths: string[]; apps?: { path: string; includeData: boolean }[]; conflictPolicy: ConflictPolicy }) =>
      pairing.startTransfer(params),
  )
  ipcMain.handle('confirmPairing', (_e, peerId: string, destDir?: string) => pairing.confirmPairing(peerId, destDir))
  ipcMain.handle('rejectPairing', (_e, peerId: string) => pairing.rejectPairing(peerId))
  ipcMain.handle('respondToIncoming', (_e, peerId: string, response: { accept: boolean; destDir?: string }) => pairing.respondToIncoming(peerId, response))
  ipcMain.handle('cancelTransfer', (_e, peerId: string) => pairing.cancelTransfer(peerId))

  ipcMain.handle('getSettings', () => pairing.settings.get())
  ipcMain.handle('setSettings', (_e, patch: Partial<ReceiveSettings>) => pairing.settings.patch(patch))
  ipcMain.handle('chooseDirectory', async () => {
    if (!mainWindow) return null
    const result = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory', 'createDirectory'] })
    return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0]
  })
  ipcMain.handle('listApplications', () => listApplications())
  // "Hangi sürümü kullanıyorsunuz?" sorusunu UI'dan yanıtlayabilmek için;
  // paketlenmiş uygulamada package.json okunamayacağı için app.getVersion().
  ipcMain.handle('getAppVersion', () => ({
    version: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    platform: process.platform,
    arch: process.arch,
  }))
  // Kullanıcıdan log istemek yerine dosyanın yerini UI'dan gösterebilmek için.
  ipcMain.handle('getLogFile', () => currentLogFile())
  ipcMain.handle('setLogLevel', (_e, level: 'trace' | 'debug' | 'info' | 'warn' | 'error') => {
    logRoot.setLevel(level)
    log('app').info('log.levelChanged', { level })
  })

  discovery.on('devicesChanged', (devices) => broadcast('devicesChanged', devices))
  pairing.on('sessionsChanged', (sessions) => broadcast('sessionsChanged', sessions))
  pairing.on('error', (peerId, message) => {
    log('app').warn('session.error', { peerId, message })
    broadcast('error', peerId, message)
  })
  pairing.on('complete', (peerId, summary) => log('app').info('session.complete', { peerId, ...summary }))
}

app.whenReady().then(() => {
  setupLogging({ userDataDir: app.getPath('userData'), isDev })
  hardenSession()
  log('app').info('ready', { version: app.getVersion(), electron: process.versions.electron, portBase: TRANSFER_CONSTANTS.controlPort })
  discovery = new DiscoveryService()
  pairing = new PairingManager(app.getPath('userData'), discovery)
  discovery.start(pairing.identity.id, pairing.identity.deviceName)
  registerIpcHandlers()
  createWindow()
  trayRefs.push(createTray(isDev))

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

// İkinci kopya başlatılınca (kısayola tekrar tıklama, dosyayı uygulamayla açma)
// o kopya çıkar ve buraya düşer: mevcut pencereyi geri getirip öne al.
app.on('second-instance', () => {
  log('app').info('secondInstance')
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow()
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  if (!mainWindow.isVisible()) mainWindow.show()
  mainWindow.focus()
})

app.on('before-quit', () => {
  log('app').info('quit')
  void logRoot.flush()
})

/**
 * Pencere kapatma davranışı.
 *
 * macOS: uygulama menü çubuğunda (tray) yaşamaya devam eder; kullanıcı Cmd+Q
 * ile çıkar, Dock ikonuna tıklayınca 'activate' pencereyi geri açar. Bu,
 * platformun beklenen davranışıdır ve alıcı tarafın arka planda dinlemeye
 * devam etmesi için de gereklidir.
 *
 * Windows/Linux: pencere kapatılınca tamamen çıkılır. Tepsi menüsünde bir
 * "Çıkış" ögesi olmadığı için arka planda kalmak, kullanıcıya kapatma yolu
 * bırakmayan bir süreç anlamına gelirdi. (Not: tepsi paneli bir kez açıldıysa
 * gizli bir BrowserWindow olarak yaşamaya devam eder ve 'window-all-closed'
 * tetiklenmez; bu yüzden ana pencerenin kapanışı doğrudan ele alınıyor.)
 */
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
