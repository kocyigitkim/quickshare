// macOS app transfer: installed-application inventory, the extra SendPlan
// roots that carry an app's bundle + user data, and the receiver-side
// destination map for the __apps__ namespace.

import { readdirSync, existsSync, mkdirSync, accessSync, constants } from 'node:fs'
import { join, basename } from 'node:path'
import { homedir } from 'node:os'
import { execFileSync } from 'node:child_process'
import type { InstalledApp } from '../shared/types.js'

interface AppBundleInfo {
  bundleId: string | null
  bundleName: string | null
}

/** Parses Contents/Info.plist via plutil (handles XML and binary plists). Null when unreadable. */
function readAppInfo(appPath: string): AppBundleInfo | null {
  const plist = join(appPath, 'Contents', 'Info.plist')
  if (!existsSync(plist)) return null
  try {
    const json = execFileSync('plutil', ['-convert', 'json', '-o', '-', plist], { maxBuffer: 8 * 1024 * 1024 }).toString('utf8')
    const parsed = JSON.parse(json) as { CFBundleIdentifier?: unknown; CFBundleName?: unknown }
    return {
      bundleId: typeof parsed.CFBundleIdentifier === 'string' ? parsed.CFBundleIdentifier : null,
      bundleName: typeof parsed.CFBundleName === 'string' ? parsed.CFBundleName : null,
    }
  } catch {
    return null
  }
}

/** Top-level *.app bundles in /Applications and ~/Applications (darwin only; no recursion). */
export function listApplications(): InstalledApp[] {
  if (process.platform !== 'darwin') return []
  const apps: InstalledApp[] = []
  for (const dir of ['/Applications', join(homedir(), 'Applications')]) {
    let names: string[]
    try {
      names = readdirSync(dir)
    } catch {
      continue
    }
    for (const name of names) {
      if (!name.endsWith('.app')) continue
      const appPath = join(dir, name)
      const info = readAppInfo(appPath)
      if (!info) continue // unreadable Info.plist — skip
      // sizeBytes stays null: walking the bundle here would be too slow for a picker.
      apps.push({ name: name.slice(0, -'.app'.length), path: appPath, bundleId: info.bundleId, sizeBytes: null })
    }
  }
  return apps.sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * SendPlan roots for one .app bundle plus its user data. Everything travels
 * under the __apps__ namespace (forward slashes) so the receiver can map it
 * outside the normal receive root.
 */
export function appSendRoots(appPath: string, includeData: boolean): { absolutePath: string; namespacePrefix: string }[] {
  const roots = [{ absolutePath: appPath, namespacePrefix: `__apps__/Applications/${basename(appPath)}` }]
  const info = readAppInfo(appPath)
  if (includeData && info?.bundleId) {
    const home = homedir()
    const supportNames = new Set<string>()
    if (info.bundleName) supportNames.add(info.bundleName)
    supportNames.add(info.bundleId)
    const candidates: { abs: string; prefix: string }[] = []
    for (const name of supportNames) {
      candidates.push({ abs: join(home, 'Library', 'Application Support', name), prefix: `__apps__/AppSupport/${name}` })
    }
    candidates.push({ abs: join(home, 'Library', 'Preferences', `${info.bundleId}.plist`), prefix: `__apps__/Preferences/${info.bundleId}.plist` })
    candidates.push({ abs: join(home, 'Library', 'Containers', info.bundleId), prefix: `__apps__/Containers/${info.bundleId}` })
    for (const c of candidates) if (existsSync(c.abs)) roots.push({ absolutePath: c.abs, namespacePrefix: c.prefix })
  }
  return roots
}

/** Receiver-side destination root per __apps__ family. */
export interface AppsDestMap {
  Applications: string
  AppSupport: string
  Preferences: string
  Containers: string
}

/**
 * Where each __apps__ family lands on this Mac. QUICKSHARE_APPS_DEST
 * redirects all four under one directory so E2E tests never touch the
 * real /Applications or ~/Library.
 */
export function buildAppsDestMap(): AppsDestMap {
  const override = process.env.QUICKSHARE_APPS_DEST
  let map: AppsDestMap
  if (override) {
    map = {
      Applications: join(override, 'Applications'),
      AppSupport: join(override, 'AppSupport'),
      Preferences: join(override, 'Preferences'),
      Containers: join(override, 'Containers'),
    }
  } else {
    const home = homedir()
    let applications = '/Applications'
    try {
      accessSync(applications, constants.W_OK)
    } catch {
      applications = join(home, 'Applications') // not writable — fall back to the per-user dir
    }
    map = {
      Applications: applications,
      AppSupport: join(home, 'Library', 'Application Support'),
      Preferences: join(home, 'Library', 'Preferences'),
      Containers: join(home, 'Library', 'Containers'),
    }
  }
  for (const root of Object.values(map)) mkdirSync(root, { recursive: true })
  return map
}
