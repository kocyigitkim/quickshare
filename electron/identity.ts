// Local device identity, PIN generation, and trusted-peer persistence.
// Mirrors Swift Services/LocalIdentity.swift, ConnectionCodeGenerator.swift, TrustedPeerStore.swift.

import { randomBytes, randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { hostname } from 'node:os'
import type { TrustedPeer } from '../shared/types.js'

export class LocalIdentity {
  readonly id: string
  readonly deviceName: string

  constructor(userDataDir: string) {
    mkdirSync(userDataDir, { recursive: true })
    const file = join(userDataDir, 'identity.json')
    if (existsSync(file)) {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as { id: string }
      this.id = parsed.id
    } else {
      this.id = randomUUID()
      writeFileSync(file, JSON.stringify({ id: this.id }))
    }
    this.deviceName = hostname()
  }
}

export function generateConnectionCode(): string {
  // 6-digit PIN, cryptographically random, zero-padded.
  const n = randomBytes(4).readUInt32BE(0) % 1_000_000
  return n.toString().padStart(6, '0')
}

export class TrustedPeerStore {
  private readonly file: string
  private peers: TrustedPeer[]

  constructor(userDataDir: string) {
    mkdirSync(userDataDir, { recursive: true })
    this.file = join(userDataDir, 'trusted-peers.json')
    this.peers = existsSync(this.file)
      ? (JSON.parse(readFileSync(this.file, 'utf8')) as TrustedPeer[])
      : []
  }

  list(): TrustedPeer[] {
    return [...this.peers]
  }

  find(peerId: string): TrustedPeer | undefined {
    return this.peers.find((p) => p.id === peerId)
  }

  upsert(peer: TrustedPeer): void {
    const idx = this.peers.findIndex((p) => p.id === peer.id)
    if (idx >= 0) this.peers[idx] = peer
    else this.peers.push(peer)
    this.persist()
  }

  remove(peerId: string): void {
    this.peers = this.peers.filter((p) => p.id !== peerId)
    this.persist()
  }

  private persist(): void {
    writeFileSync(this.file, JSON.stringify(this.peers, null, 2))
  }
}
