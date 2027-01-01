// Mirrors ../../../electron/identity.ts, backed by AsyncStorage instead of
// JSON files on disk.

import AsyncStorage from '@react-native-async-storage/async-storage'
import DeviceInfo from 'react-native-device-info'
import { v4 as uuidv4 } from 'uuid'
import type { TrustedPeer } from '../shared/types'

const IDENTITY_KEY = 'quickshare.identity'
const TRUSTED_PEERS_KEY = 'quickshare.trustedPeers'

export class LocalIdentity {
  id = ''
  deviceName = ''

  async load(): Promise<void> {
    const stored = await AsyncStorage.getItem(IDENTITY_KEY)
    if (stored) {
      this.id = JSON.parse(stored).id
    } else {
      this.id = uuidv4()
      await AsyncStorage.setItem(IDENTITY_KEY, JSON.stringify({ id: this.id }))
    }
    this.deviceName = (await DeviceInfo.getDeviceName()) || DeviceInfo.getModel()
  }
}

/**
 * react-native-get-random-values (index.js'te yükleniyor) `crypto.getRandomValues`
 * sağlar. RN'in TypeScript yapılandırması DOM kütüphanesini içermediği için
 * tip burada daraltılmış biçimde bildirilir.
 */
declare const crypto: { getRandomValues<T extends ArrayBufferView>(array: T): T }

export function generateConnectionCode(): string {
  // Math.random() tahmin edilebilir bir PRNG'dir; eşleşme kodu güvenlik
  // amaçlı karşılaştırıldığı için kriptografik kaynak kullanılır.
  // react-native-get-random-values index.js'te yükleniyor, yani
  // crypto.getRandomValues her zaman mevcut (masaüstündeki
  // randomBytes(4).readUInt32BE(0) % 1_000_000 ile aynı davranış).
  const buf = new Uint32Array(1)
  crypto.getRandomValues(buf)
  return (buf[0] % 1_000_000).toString().padStart(6, '0')
}

export class TrustedPeerStore {
  private peers: TrustedPeer[] = []

  async load(): Promise<void> {
    const stored = await AsyncStorage.getItem(TRUSTED_PEERS_KEY)
    this.peers = stored ? JSON.parse(stored) : []
  }

  list(): TrustedPeer[] {
    return [...this.peers]
  }

  find(peerId: string): TrustedPeer | undefined {
    return this.peers.find((p) => p.id === peerId)
  }

  async upsert(peer: TrustedPeer): Promise<void> {
    const idx = this.peers.findIndex((p) => p.id === peer.id)
    if (idx >= 0) this.peers[idx] = peer
    else this.peers.push(peer)
    await this.persist()
  }

  async remove(peerId: string): Promise<void> {
    this.peers = this.peers.filter((p) => p.id !== peerId)
    await this.persist()
  }

  private async persist(): Promise<void> {
    await AsyncStorage.setItem(TRUSTED_PEERS_KEY, JSON.stringify(this.peers))
  }
}
