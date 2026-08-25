// Test koşucusu ile eş süreçleri (peer runner) arasındaki stdio protokolü.
// Satır başına bir JSON nesnesi; komutlar stdin'den, olaylar stdout'tan.

import type { LogRecord } from '../../shared/logger.js'

export interface Command {
  id: number
  cmd:
    | 'info'
    | 'listDevices'
    | 'waitForDevice'
    | 'seedDevice'
    | 'startTransfer'
    | 'confirmPairing'
    | 'rejectPairing'
    | 'respondToIncoming'
    | 'cancelTransfer'
    | 'setSettings'
    | 'forgetPeers'
    | 'killDataChannels'
    | 'killControl'
    | 'setLogLevel'
    | 'shutdown'
  [key: string]: unknown
}

export type Event =
  | { ev: 'ready'; identityId: string; deviceName: string; controlPort: number; receiveBase: string; stack: 'desktop' | 'mobile'; platform: string }
  | { ev: 'sessions'; sessions: unknown[] }
  | { ev: 'complete'; peerId: string; summary: unknown }
  | { ev: 'peerError'; peerId: string; message: string }
  | { ev: 'log'; record: LogRecord }
  | { ev: 'result'; id: number; ok: true; value: unknown }
  | { ev: 'result'; id: number; ok: false; error: { message: string; stack?: string; code?: string } }
  | { ev: 'fatal'; error: { message: string; stack?: string } }
