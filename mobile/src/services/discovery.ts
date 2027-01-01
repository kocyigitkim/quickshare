// Mirrors ../../../electron/discovery.ts — same UDP broadcast announce/listen
// protocol, so phones and desktops discover each other on the same LAN.

import dgram from 'react-native-udp'
import type UdpSocket from 'react-native-udp/lib/types/UdpSocket'
import { Buffer } from 'buffer'
import { TRANSFER_CONSTANTS, type DiscoveredDevice } from '../shared/types'
import { log } from '../shared/logger'

const ANNOUNCE_TYPE = 'quickshare-announce'

// ../../../electron/discovery.ts aynası: duyurular kimliği doğrulanmamış
// UDP paketleridir; alanlar doğrulanır ve cihaz haritası sınırlanır.
const MAX_TRACKED_DEVICES = 256
const MAX_NAME_LENGTH = 64
const MAX_ID_LENGTH = 64

function parseAnnounce(raw: unknown): AnnouncePayload | null {
  if (!raw || typeof raw !== 'object') return null
  const p = raw as Record<string, unknown>
  if (p.type !== ANNOUNCE_TYPE) return null
  if (typeof p.identityId !== 'string' || p.identityId.length === 0 || p.identityId.length > MAX_ID_LENGTH) return null
  if (typeof p.deviceName !== 'string' || p.deviceName.length > MAX_NAME_LENGTH) return null
  if (typeof p.controlPort !== 'number' || !Number.isInteger(p.controlPort) || p.controlPort < 1 || p.controlPort > 65535) return null
  return {
    type: ANNOUNCE_TYPE,
    identityId: p.identityId,
    deviceName: p.deviceName.replace(/[\u0000-\u001f\u007f]/g, '').trim() || 'Cihaz',
    controlPort: p.controlPort,
  }
}

interface AnnouncePayload {
  type: typeof ANNOUNCE_TYPE
  identityId: string
  deviceName: string
  controlPort: number
}

type Listener = (devices: DiscoveredDevice[]) => void

export class DiscoveryService {
  private readonly log = log('discovery')
  private announcesSent = 0
  private announceErrors = 0
  private socket: UdpSocket | null = null
  private readonly devices = new Map<string, DiscoveredDevice>()
  private announceTimer: ReturnType<typeof setInterval> | null = null
  private sweepTimer: ReturnType<typeof setInterval> | null = null
  private readonly listeners = new Set<Listener>()

  onDevicesChanged(cb: Listener): () => void {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }

  start(identityId: string, deviceName: string): void {
    const socket: UdpSocket = dgram.createSocket({ type: 'udp4', reusePort: true })
    this.socket = socket
    // EADDRINUSE / Wi-Fi geçiş hataları uygulamayı düşürmemeli — ama
    // "cihaz görünmüyor" şikayetinin sebebi çoğu zaman tam burasıdır.
    socket.on('error', (err: unknown) => {
      this.announceErrors += 1
      this.log.error('socket.error', err, { announcesSent: this.announcesSent })
    })

    socket.on('message', (msg: Buffer, rinfo: { address: string }) => {
      if (msg.length > 4096) {
        this.log.warn('announce.oversized', { from: rinfo.address, bytes: msg.length })
        return
      }
      let payload: AnnouncePayload | null
      try {
        payload = parseAnnounce(JSON.parse(msg.toString('utf8')))
      } catch (err) {
        this.log.warn('announce.malformed', { from: rinfo.address, bytes: msg.length }, err)
        return
      }
      if (!payload) {
        this.log.warn('announce.invalid', { from: rinfo.address, bytes: msg.length })
        return
      }
      if (payload.identityId === identityId) return
      if (!this.devices.has(payload.identityId) && this.devices.size >= MAX_TRACKED_DEVICES) {
        this.log.warn('announce.capacityReached', { from: rinfo.address, tracked: this.devices.size, limit: MAX_TRACKED_DEVICES })
        return
      }
      if (!this.devices.has(payload.identityId)) {
        this.log.info('device.found', { identityId: payload.identityId, name: payload.deviceName, host: rinfo.address, controlPort: payload.controlPort })
      }
      this.devices.set(payload.identityId, {
        identityId: payload.identityId,
        name: payload.deviceName,
        host: rinfo.address,
        controlPort: payload.controlPort,
        lastSeenMs: Date.now(),
      })
      this.emitChanged()
    })

    socket.bind(TRANSFER_CONSTANTS.discoveryPort, () => {
      socket.setBroadcast(true)
      this.log.info('bound', { port: TRANSFER_CONSTANTS.discoveryPort, identityId, deviceName, controlPort: TRANSFER_CONSTANTS.controlPort })
      const announce = () => {
        const payload: AnnouncePayload = { type: ANNOUNCE_TYPE, identityId, deviceName, controlPort: TRANSFER_CONSTANTS.controlPort }
        const buf = Buffer.from(JSON.stringify(payload), 'utf8')
        socket.send(buf, 0, buf.length, TRANSFER_CONSTANTS.discoveryPort, '255.255.255.255', (err?: unknown) => {
          if (err) {
            this.announceErrors += 1
            this.log.error('announce.failed', err, { errors: this.announceErrors })
          } else {
            this.announcesSent += 1
            if (this.announcesSent === 1 || this.announcesSent % 20 === 0) this.log.debug('announce.sent', { count: this.announcesSent, devices: this.devices.size })
          }
        })
      }
      announce()
      this.announceTimer = setInterval(announce, TRANSFER_CONSTANTS.discoveryAnnounceIntervalMs)
    })

    this.sweepTimer = setInterval(() => {
      const cutoff = Date.now() - TRANSFER_CONSTANTS.discoveryStaleAfterMs
      let changed = false
      for (const [id, device] of this.devices) {
        if (device.lastSeenMs < cutoff) {
          this.log.info('device.lost', { identityId: id, name: device.name, host: device.host })
          this.devices.delete(id)
          changed = true
        }
      }
      if (changed) this.emitChanged()
    }, 5000)
  }

  list(): DiscoveredDevice[] {
    return [...this.devices.values()]
  }

  /** Lets a QR-scanned device show up immediately in the list without waiting for its next broadcast. */
  addKnownDevice(device: DiscoveredDevice): void {
    this.devices.set(device.identityId, device)
    this.emitChanged()
  }

  stop(): void {
    this.log.info('stop', { announcesSent: this.announcesSent, announceErrors: this.announceErrors, devices: this.devices.size })
    if (this.announceTimer) clearInterval(this.announceTimer)
    if (this.sweepTimer) clearInterval(this.sweepTimer)
    this.socket?.close()
    this.socket = null
  }

  private emitChanged(): void {
    const list = this.list()
    this.listeners.forEach((cb) => cb(list))
  }
}
