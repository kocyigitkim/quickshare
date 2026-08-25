// Persisted receive settings (auto-accept + default receive directory).
// Follows the same tiny-JSON-store style as identity.ts.

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { ReceiveSettings } from '../shared/types.js'

const DEFAULTS: ReceiveSettings = { autoAccept: true, defaultReceiveDir: null, language: 'system' }

export class SettingsStore {
  private readonly file: string
  private settings: ReceiveSettings

  constructor(userDataDir: string) {
    mkdirSync(userDataDir, { recursive: true })
    this.file = join(userDataDir, 'settings.json')
    this.settings = existsSync(this.file)
      ? { ...DEFAULTS, ...(JSON.parse(readFileSync(this.file, 'utf8')) as Partial<ReceiveSettings>) }
      : { ...DEFAULTS }
  }

  get(): ReceiveSettings {
    return { ...this.settings }
  }

  patch(patch: Partial<ReceiveSettings>): ReceiveSettings {
    this.settings = { ...this.settings, ...patch }
    writeFileSync(this.file, JSON.stringify(this.settings, null, 2))
    return this.get()
  }
}
