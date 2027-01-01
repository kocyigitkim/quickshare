// Test verisi üretimi ve hedefte doğrulama.
//
// Büyük dosyalar deterministik bir PRNG ile üretilir: içerik sıkıştırılamaz
// (gerçek medya gibi davranır) ama tohumdan yeniden üretilebilir, yani
// GB'lık dosyayı bellekte tutmaya gerek kalmadan doğrulanabilir.

import { mkdirSync, writeFileSync, openSync, writeSync, closeSync, symlinkSync, readdirSync, lstatSync, readlinkSync, createReadStream, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, relative, dirname } from 'node:path'

/** xorshift128+ — hızlı, deterministik, sıkıştırılamaz bayt akışı. */
function fillPseudoRandom(buf: Buffer, seed: number): void {
  let s0 = seed >>> 0 || 0x9e3779b9
  let s1 = (seed * 0x85ebca6b) >>> 0 || 0x243f6a88
  for (let i = 0; i + 4 <= buf.length; i += 4) {
    let x = s0
    const y = s1
    s0 = y
    x ^= x << 23
    x >>>= 0
    x ^= x >>> 17
    x ^= y ^ (y >>> 26)
    s1 = x >>> 0
    buf.writeUInt32LE((s0 + s1) >>> 0, i)
  }
}

export interface BigFileResult {
  path: string
  size: number
  sha256: string
}

/**
 * Belirtilen boyutta, sıkıştırılamaz içerikli bir dosya yazar ve SHA-256'sını
 * akış halinde hesaplar — 10GB'lık bir dosyada bile bellek sabit kalır.
 */
export function writeBigFile(path: string, sizeBytes: number, seed = 1): BigFileResult {
  mkdirSync(dirname(path), { recursive: true })
  const blockSize = 8 * 1024 * 1024
  const block = Buffer.alloc(blockSize)
  const hash = createHash('sha256')
  const fd = openSync(path, 'w')
  try {
    let written = 0
    let counter = seed
    while (written < sizeBytes) {
      const n = Math.min(blockSize, sizeBytes - written)
      fillPseudoRandom(block, counter++)
      // Blok sınırını da içeriğe karıştır ki blok tekrarı olmasın.
      block.writeUInt32LE(counter >>> 0, 0)
      const slice = block.subarray(0, n)
      writeSync(fd, slice, 0, n)
      hash.update(slice)
      written += n
    }
  } finally {
    closeSync(fd)
  }
  return { path, size: sizeBytes, sha256: hash.digest('hex') }
}

export interface TreeSpec {
  /** göreli yol -> byte boyutu (içerik tohumdan üretilir) */
  files?: Record<string, number>
  /** göreli yol -> tam içerik (kodlama/isim testleri için) */
  textFiles?: Record<string, string>
  /** göreli link yolu -> hedef (göreli) */
  symlinks?: Record<string, string>
  /** boş bırakılacak dizinler */
  emptyDirs?: string[]
}

export function buildTree(root: string, spec: TreeSpec): void {
  mkdirSync(root, { recursive: true })
  for (const dir of spec.emptyDirs ?? []) mkdirSync(join(root, dir), { recursive: true })
  for (const [rel, size] of Object.entries(spec.files ?? {})) {
    writeBigFile(join(root, rel), size, hashSeed(rel))
  }
  for (const [rel, content] of Object.entries(spec.textFiles ?? {})) {
    const target = join(root, rel)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, content, 'utf8')
  }
  for (const [rel, target] of Object.entries(spec.symlinks ?? {})) {
    const linkPath = join(root, rel)
    mkdirSync(dirname(linkPath), { recursive: true })
    symlinkSync(target, linkPath)
  }
}

function hashSeed(text: string): number {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

export interface TreeEntry {
  kind: 'file' | 'directory' | 'symlink'
  size: number
  sha256?: string
  linkTarget?: string
}

/** Bir ağacı göreli yol -> içerik özeti haritasına indirger. */
export async function snapshotTree(root: string, options: { hashFiles?: boolean } = {}): Promise<Map<string, TreeEntry>> {
  const hashFiles = options.hashFiles ?? true
  const out = new Map<string, TreeEntry>()
  const walk = async (dir: string): Promise<void> => {
    for (const name of readdirSync(dir).sort()) {
      const abs = join(dir, name)
      const rel = relative(root, abs).split('\\').join('/')
      // A concurrent transfer can rename its partial file after readdir.
      const st = lstatSync(abs, { throwIfNoEntry: false })
      if (!st && name.endsWith('.qspart')) continue
      if (!st) throw new Error('Missing file during snapshot: ' + abs)
      if (st.isSymbolicLink()) {
        out.set(rel, { kind: 'symlink', size: 0, linkTarget: readlinkSync(abs) })
      } else if (st.isDirectory()) {
        out.set(rel, { kind: 'directory', size: 0 })
        await walk(abs)
      } else {
        out.set(rel, { kind: 'file', size: st.size, sha256: hashFiles ? await hashFile(abs) : undefined })
      }
    }
  }
  await walk(root)
  return out
}

export function hashFile(path: string): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const h = createHash('sha256')
    const rs = createReadStream(path, { highWaterMark: 8 * 1024 * 1024 })
    rs.on('data', (c) => h.update(c))
    rs.on('error', reject)
    rs.on('end', () => resolvePromise(h.digest('hex')))
  })
}

export interface TreeDiff {
  missing: string[]
  extra: string[]
  sizeMismatch: { path: string; expected: number; actual: number }[]
  contentMismatch: string[]
  kindMismatch: { path: string; expected: string; actual: string }[]
}

export function diffTrees(expected: Map<string, TreeEntry>, actual: Map<string, TreeEntry>, options: { ignoreSymlinks?: boolean } = {}): TreeDiff {
  const diff: TreeDiff = { missing: [], extra: [], sizeMismatch: [], contentMismatch: [], kindMismatch: [] }
  for (const [path, exp] of expected) {
    if (options.ignoreSymlinks && exp.kind === 'symlink') continue
    const act = actual.get(path)
    if (!act) {
      diff.missing.push(path)
      continue
    }
    if (act.kind !== exp.kind) diff.kindMismatch.push({ path, expected: exp.kind, actual: act.kind })
    else if (exp.kind === 'file') {
      if (act.size !== exp.size) diff.sizeMismatch.push({ path, expected: exp.size, actual: act.size })
      else if (exp.sha256 && act.sha256 && exp.sha256 !== act.sha256) diff.contentMismatch.push(path)
    }
  }
  for (const path of actual.keys()) if (!expected.has(path)) diff.extra.push(path)
  return diff
}

export function describeDiff(diff: TreeDiff): string {
  const parts: string[] = []
  if (diff.missing.length) parts.push(`eksik (${diff.missing.length}): ${diff.missing.slice(0, 10).join(', ')}`)
  if (diff.extra.length) parts.push(`fazladan (${diff.extra.length}): ${diff.extra.slice(0, 10).join(', ')}`)
  if (diff.kindMismatch.length) parts.push(`tür uyuşmazlığı: ${JSON.stringify(diff.kindMismatch.slice(0, 5))}`)
  if (diff.sizeMismatch.length) parts.push(`boyut uyuşmazlığı: ${JSON.stringify(diff.sizeMismatch.slice(0, 5))}`)
  if (diff.contentMismatch.length) parts.push(`içerik (checksum) uyuşmazlığı (${diff.contentMismatch.length}): ${diff.contentMismatch.slice(0, 10).join(', ')}`)
  return parts.length === 0 ? 'fark yok' : parts.join('\n')
}

export function isDiffEmpty(diff: TreeDiff): boolean {
  return diff.missing.length === 0 && diff.sizeMismatch.length === 0 && diff.contentMismatch.length === 0 && diff.kindMismatch.length === 0
}

/** Diskte kullanılabilir alanı (byte) döndürür — büyük dosya testleri bunu kontrol eder. */
export function freeDiskBytes(path: string): number {
  const { statfsSync } = require('node:fs') as typeof import('node:fs')
  const st = statfsSync(path)
  return Number(st.bavail) * Number(st.bsize)
}

export function fileSize(path: string): number {
  return statSync(path).size
}
