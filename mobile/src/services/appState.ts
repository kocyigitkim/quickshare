// Unlike the Electron app (main process + renderer over IPC), everything
// here runs in one JS context, so screens can use these singletons directly.

import { DiscoveryService } from './discovery'
import { PairingManager } from './pairing'
import { setupLogging, dumpLogs, logFilePath, flushLogs, logRing } from './logSink'
import { logRoot } from '../shared/logger'

declare const __DEV__: boolean
declare const global: unknown

// Loglama, ilk soket açılmadan önce kurulmalı — aksi halde başlangıç
// hataları (EADDRINUSE, izin reddi) hiçbir yere yazılmaz.
setupLogging()

export const discovery = new DiscoveryService()
export const pairingManager = new PairingManager(discovery)

// DEV-only automation hook for the external test harness (Hermes CDP)
if (__DEV__) {
  (global as any).__qs = {
    pairingManager,
    discovery,
    // Log erişimi: harness aktarım sonrası tam kaydı çekebilsin.
    logs: { dumpLogs, logFilePath, flushLogs, snapshot: (sid?: string) => logRing.snapshot(sid), setLevel: (l: any) => logRoot.setLevel(l) },
  }
}

let started: Promise<void> | null = null

export function ensureStarted(): Promise<void> {
  if (!started) {
    started = pairingManager.init().then(() => {
      discovery.start(pairingManager.identity.id, pairingManager.identity.deviceName)
    })
  }
  return started
}
