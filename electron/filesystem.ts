import { readdirSync, lstatSync, readlinkSync, mkdirSync } from 'node:fs'
import { join, relative, basename } from 'node:path'
import { homedir } from 'node:os'
import { ItemKind, type MigrationItem, type ReceiveSettings } from '../shared/types.js'

/**
 * Recursively walks `rootDir`, yielding MigrationItems with paths relative
 * to rootDir. If rootDir is itself a single file, returns one item with an
 * empty relativePath (the caller addresses it by the root's own name).
 */
export function scanTree(rootDir: string): MigrationItem[] {
  const rootStat = lstatSync(rootDir)
  if (rootStat.isFile()) {
    return [{ relativePath: '', kind: ItemKind.file, size: rootStat.size, mtimeMs: rootStat.mtimeMs, mode: rootStat.mode }]
  }

  const items: MigrationItem[] = []
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const abs = join(dir, name)
      const rel = relative(rootDir, abs)
      const lst = lstatSync(abs)
      if (lst.isSymbolicLink()) {
        items.push({
          relativePath: rel,
          kind: ItemKind.symlink,
          size: 0,
          mtimeMs: lst.mtimeMs,
          mode: lst.mode,
          linkTarget: readlinkSync(abs),
        })
      } else if (lst.isDirectory()) {
        items.push({ relativePath: rel, kind: ItemKind.directory, size: 0, mtimeMs: lst.mtimeMs, mode: lst.mode })
        walk(abs)
      } else {
        items.push({ relativePath: rel, kind: ItemKind.file, size: lst.size, mtimeMs: lst.mtimeMs, mode: lst.mode })
      }
    }
  }
  walk(rootDir)
  return items
}

/** Everything a given sender sends lands under <baseDir>/<sender name>/ (baseDir defaults to ~/Downloads/QuickShare). */
export function receiveRootFor(senderDeviceName: string, baseDir?: string | null): string {
  // The name is peer-controlled: strip separators/NULs and dot-only names
  // ("..") so it can never escape the QuickShare folder.
  const safeName = basename(senderDeviceName).replace(/[\\/\0]/g, '_').replace(/^\.+$/, '') || 'device'
  const root = join(baseDir ?? join(homedir(), 'Downloads', 'QuickShare'), safeName)
  mkdirSync(root, { recursive: true })
  return root
}

/** Default receive root: (defaultReceiveDir ?? ~/Downloads/QuickShare)/<sanitized peer name>. */
export function resolveReceiveRoot(settings: ReceiveSettings, peerName: string): string {
  return receiveRootFor(peerName, settings.defaultReceiveDir)
}
