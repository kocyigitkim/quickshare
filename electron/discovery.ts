// LAN device discovery over UDP broadcast (no mDNS dependency).
// Every instance periodically announces itself and listens for others'
// announcements, building a live list of nearby QuickShare devices.

import { EventEmitter } from 'node:events'
import dgram from 'node:dgram'
import { TRANSFER_CONSTANTS, type DiscoveredDevice } from '../shared/types.js'
import { log } from '../shared/logger.js'

const ANNOUNCE_TYPE = 'quickshare-announce'

/**
 * Keşif duyuruları kimliği doğrulanmamış UDP paketleridir: LAN'daki herhangi
 * biri saniyede binlerce farklı identityId ile duyuru gönderip cihaz
 * haritasını ve her 'devicesChanged' yayınını şişirebilir. Bu yüzden alanlar
 * tip/uzunluk açısından doğrulanır ve harita üst sınırla tutulur.
 */
const MAX_TRACKED_DEVICES = 256
const MAX_NAME_LENGTH = 64
const MAX_ID_LENGTH = 64

/** Duyuru yükünü doğrular; geçersizse null döner. */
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
    // Cihaz adı arayüzde gösteriliyor ve alıcıda klasör adına giriyor:
    // kontrol karakterlerini burada temizle.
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

export class DiscoveryService extends EventEmitter {
  private readonly log = log('discovery')
  private announcesSent = 0
  private announceErrors = 0
  private socket: dgram.Socket | null = null
  private readonly devices = new Map<string, DiscoveredDevice>()
  private announceTimer: ReturnType<typeof setInterval> | null = null
  private sweepTimer: ReturnType<typeof setInterval> | null = null

  start(identityId: string, deviceName: string): void {
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true })
    this.socket = socket
    // A failed broadcast send (e.g. no network) emits 'error'; unhandled it
    // would crash the process.
    // Yayın gönderimi başarısız olabilir (ağ yok, arayüz kapandı) — bunu
    // sessizce yutmak "cihaz görünmüyor" şikayetinin en sık sebebi.
    socket.on('error', (err) => {
      this.announceErrors += 1
      this.log.error('socket.error', err, { announcesSent: this.announcesSent })
    })

    socket.on('message', (msg, rinfo) => {
      // Aşırı büyük paketi JSON.parse'a bile verme.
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
      // Yeni bir kimlik ve harita doluysa: kayıt kabul etme (mevcut
      // cihazların tazelenmesi engellenmez, yalnızca sınırsız büyüme durur).
      if (!this.devices.has(payload.identityId) && this.devices.size >= MAX_TRACKED_DEVICES) {
        this.log.warn('announce.capacityReached', { from: rinfo.address, tracked: this.devices.size, limit: MAX_TRACKED_DEVICES })
        return
      }
      const isNew = !this.devices.has(payload.identityId)
      if (isNew) this.log.info('device.found', { identityId: payload.identityId, name: payload.deviceName, host: rinfo.address, controlPort: payload.controlPort })
      this.devices.set(payload.identityId, {
        identityId: payload.identityId,
        name: payload.deviceName,
        host: rinfo.address,
        controlPort: payload.controlPort,
        lastSeenMs: Date.now(),
      })
      this.emit('devicesChanged', this.list())
    })

    socket.bind(TRANSFER_CONSTANTS.discoveryPort, () => {
      socket.setBroadcast(true)
      this.log.info('bound', { port: TRANSFER_CONSTANTS.discoveryPort, identityId, deviceName, controlPort: TRANSFER_CONSTANTS.controlPort })
      const announce = () => {
        const payload: AnnouncePayload = { type: ANNOUNCE_TYPE, identityId, deviceName, controlPort: TRANSFER_CONSTANTS.controlPort }
        const buf = Buffer.from(JSON.stringify(payload), 'utf8')
        socket.send(buf, TRANSFER_CONSTANTS.discoveryPort, '255.255.255.255', (err) => {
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
          this.log.info('device.lost', { identityId: id, name: device.name, host: device.host, staleMs: Date.now() - device.lastSeenMs })
          this.devices.delete(id)
          changed = true
        }
      }
      if (changed) this.emit('devicesChanged', this.list())
    }, 5000)
  }

  list(): DiscoveredDevice[] {
    return [...this.devices.values()]
  }

  /**
   * Bir cihazı yayını beklemeden listeye ekler (mobildeki addKnownDevice ile
   * aynı amaç: QR ile taranan / elle girilen adres hemen görünsün).
   */
  addKnownDevice(device: DiscoveredDevice): void {
    this.log.info('device.seeded', { identityId: device.identityId, host: device.host, controlPort: device.controlPort })
    this.devices.set(device.identityId, device)
    this.emit('devicesChanged', this.list())
  }

  stop(): void {
    this.log.info('stop', { announcesSent: this.announcesSent, announceErrors: this.announceErrors, devices: this.devices.size })
    if (this.announceTimer) clearInterval(this.announceTimer)
    if (this.sweepTimer) clearInterval(this.sweepTimer)
    this.socket?.close()
    this.socket = null
  }
}
