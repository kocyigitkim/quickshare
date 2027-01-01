// QR is not a separate pairing protocol — it's just a second way to learn a
// device's host/port/identity when UDP broadcast discovery can't (different
// subnet, AP/client isolation on some WiFi networks). Once scanned, the
// device is injected into the same discovered-devices list, and the normal
// mutual-code-confirm pairing flow runs unchanged.

import { NetworkInfo } from 'react-native-network-info'
import { TRANSFER_CONSTANTS, type QrPairingPayload } from '../shared/types'
import type { LocalIdentity } from './identity'

export async function buildQrPayload(identity: LocalIdentity): Promise<QrPairingPayload | null> {
  const host = await NetworkInfo.getIPV4Address()
  if (!host) return null
  return { v: 1, identityId: identity.id, deviceName: identity.deviceName, host, controlPort: TRANSFER_CONSTANTS.controlPort }
}

export function parseQrPayload(raw: string): QrPairingPayload | null {
  try {
    const parsed = JSON.parse(raw)
    if (parsed && parsed.v === 1 && typeof parsed.identityId === 'string' && typeof parsed.host === 'string' && typeof parsed.controlPort === 'number') {
      return parsed as QrPairingPayload
    }
    return null
  } catch {
    return null
  }
}
