// Mirrors the file-facing parts of ../../../electron/filesystem.ts + pathSanitizer.ts,
// on top of react-native-blob-util. Mobile only ever sends individual picked
// files (no folder trees), so scanTree always yields exactly one MigrationItem.

import RNFetchBlob from 'react-native-blob-util'
import { ItemKind, type MigrationItem } from '../shared/types'

/** RN'de POSIX izin bitleri okunamaz; alıcının chmod'u anlamlı olsun diye standart dosya izni bildirilir. */
const DEFAULT_FILE_MODE = 0o644

export async function scanTree(path: string): Promise<MigrationItem[]> {
  const stat = await RNFetchBlob.fs.stat(path)
  return [{ relativePath: '', kind: ItemKind.file, size: Number(stat.size), mtimeMs: Number(stat.lastModified), mode: DEFAULT_FILE_MODE }]
}

/** Everything a given sender sends lands under <app Documents>/QuickShare/<sender name>/. */
export async function receiveRootFor(senderDeviceName: string): Promise<string> {
  // device name is remote input going into a path: strip separators, colons, '..' runs and leading dots
  const safeName = senderDeviceName.replace(/[\\/:]/g, '_').replace(/\.{2,}/g, '_').replace(/^\./, '_') || 'device'
  const base = `${RNFetchBlob.fs.dirs.DocumentDir}/QuickShare`
  if (!(await RNFetchBlob.fs.exists(base))) await RNFetchBlob.fs.mkdir(base)
  const root = `${base}/${safeName}`
  if (!(await RNFetchBlob.fs.exists(root))) await RNFetchBlob.fs.mkdir(root)
  return root
}

export function sanitizeRelativePath(relativePath: string): string | null {
  if (!relativePath || relativePath.includes('\0')) return null
  const normalized = relativePath.replace(/\\/g, '/')
  const segments = normalized.split('/').filter((s) => s.length > 0)
  if (segments.length === 0) return null
  if (segments.some((s) => s === '.' || s === '..')) return null
  return segments.join('/')
}

export function resolveDestination(receiveRoot: string, sanitizedRelativePath: string): string | null {
  // the sanitizer already rejects '.'/'..' segments — re-normalize after joining as defense in depth
  const segments: string[] = []
  for (const seg of `${receiveRoot}/${sanitizedRelativePath}`.split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') segments.pop()
    else segments.push(seg)
  }
  const target = `/${segments.join('/')}`
  return target.startsWith(`${receiveRoot}/`) ? target : null
}
