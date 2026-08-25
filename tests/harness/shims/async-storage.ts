// AsyncStorage -> tek bir JSON dosyası (QS_STORAGE_FILE ile cihaz başına ayrı).
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

const file = process.env.QS_STORAGE_FILE ?? '/tmp/qs-async-storage.json'

function read(): Record<string, string> {
  if (!existsSync(file)) return {}
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>
  } catch {
    return {}
  }
}

function persist(data: Record<string, string>): void {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(data))
}

export default {
  async getItem(key: string): Promise<string | null> {
    return read()[key] ?? null
  },
  async setItem(key: string, value: string): Promise<void> {
    const data = read()
    data[key] = value
    persist(data)
  },
  async removeItem(key: string): Promise<void> {
    const data = read()
    delete data[key]
    persist(data)
  },
}
