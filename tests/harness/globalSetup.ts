// Testler koşmadan önce eş süreç paketlerini derler; kaynak değiştiğinde
// bayat bir paketle test etmeyi imkânsız kılar.
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export default function setup(): void {
  const here = resolve(fileURLToPath(import.meta.url), '..')
  execFileSync(process.execPath, [resolve(here, 'build.mjs')], { stdio: 'inherit' })
}
