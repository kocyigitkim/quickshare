// electron-builder `afterSign` kancası — macOS notarization.
//
// Tasarım kuralı: KİMLİK BİLGİSİ KODA GÖMÜLMEZ. Her şey ortam değişkeninden
// okunur ve eksikse adım SESSİZCE ATLANIR; böylece yerel geliştirmede
// `npx electron-builder --dir -m` sertifikasız makinede de çalışmaya devam eder.
//
// Gerekli ortam değişkenleri (üçü birden):
//   APPLE_ID                     — Apple Developer hesabının e-postası
//   APPLE_APP_SPECIFIC_PASSWORD  — appleid.apple.com'dan üretilen app-specific şifre
//   APPLE_TEAM_ID                — 10 karakterlik Team ID
//
// İsteğe bağlı:
//   SKIP_NOTARIZE=1              — üçü de tanımlıyken bile atla (hızlı yerel dist)
//
// Yeni bağımlılık eklemez: doğrudan Xcode'un `xcrun notarytool` + `xcrun stapler`
// araçlarını kullanır (Xcode 13+ / Command Line Tools gerekir).

const { execFileSync, spawnSync } = require('node:child_process')
const { existsSync, mkdtempSync, rmSync } = require('node:fs')
const { join } = require('node:path')
const { tmpdir } = require('node:os')

function log(message) {
  console.log(`  • notarize  ${message}`)
}

/** Uygulama gerçekten bir Developer ID kimliğiyle imzalanmış mı? Ad-hoc/imzasız ise notarization anlamsızdır. */
function isDeveloperIdSigned(appPath) {
  const res = spawnSync('codesign', ['-dv', '--verbose=2', appPath], { encoding: 'utf8' })
  const out = `${res.stdout || ''}${res.stderr || ''}`
  return /Authority=Developer ID Application/.test(out)
}

module.exports = async function notarizing(context) {
  const { electronPlatformName, appOutDir } = context
  if (electronPlatformName !== 'darwin') return

  const appName = context.packager.appInfo.productFilename
  const appPath = join(appOutDir, `${appName}.app`)
  if (!existsSync(appPath)) {
    log(`atlandı — .app bulunamadı: ${appPath}`)
    return
  }

  if (process.env.SKIP_NOTARIZE === '1') {
    log('atlandı — SKIP_NOTARIZE=1')
    return
  }

  const appleId = process.env.APPLE_ID
  const password = process.env.APPLE_APP_SPECIFIC_PASSWORD
  const teamId = process.env.APPLE_TEAM_ID
  if (!appleId || !password || !teamId) {
    log('atlandı — APPLE_ID / APPLE_APP_SPECIFIC_PASSWORD / APPLE_TEAM_ID tanımlı değil')
    return
  }

  if (!isDeveloperIdSigned(appPath)) {
    log('atlandı — uygulama "Developer ID Application" kimliğiyle imzalanmamış')
    return
  }

  const workDir = mkdtempSync(join(tmpdir(), 'quickshare-notarize-'))
  const zipPath = join(workDir, `${appName}.zip`)
  try {
    log(`arşivleniyor: ${appName}.app`)
    execFileSync('ditto', ['-c', '-k', '--keepParent', appPath, zipPath], { stdio: 'inherit' })

    log('notarytool submit --wait (birkaç dakika sürebilir)')
    execFileSync(
      'xcrun',
      [
        'notarytool',
        'submit',
        zipPath,
        '--apple-id',
        appleId,
        '--team-id',
        teamId,
        '--password',
        password, // argv'de görünür ama yalnızca yerel/CI süreçte; log'a yazılmaz
        '--wait',
      ],
      { stdio: 'inherit' },
    )

    log('stapler staple')
    execFileSync('xcrun', ['stapler', 'staple', appPath], { stdio: 'inherit' })
    log('tamam — bilet .app içine iliştirildi')
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }
}
