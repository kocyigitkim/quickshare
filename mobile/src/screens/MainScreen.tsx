import React, { useEffect, useMemo, useRef, useState } from 'react'
import { View, Text, TouchableOpacity, ScrollView, StyleSheet } from 'react-native'
import type { NativeStackScreenProps } from '@react-navigation/native-stack'
import Icon from '@react-native-vector-icons/ionicons'
import { ConflictPolicy, type DiscoveredDevice, type PeerSession, type TrustedPeer } from '../shared/types'
import { colors, radius } from '../theme'
import { discovery, pairingManager } from '../services/appState'
import { pickFiles, type PickedFile } from '../services/filePicker'
import GlassBackground from '../components/GlassBackground'
import GlassEdge from '../components/GlassEdge'
import GlassCard from '../components/GlassCard'
import GlassButton from '../components/GlassButton'
import SegmentedControl from '../components/SegmentedControl'
import DeviceRow, { type DeviceRowData } from '../components/DeviceRow'
import FileTypeTile from '../components/FileTypeTile'
import type { RootStackParamList } from '../navigation/types'

type Filter = 'trusted' | 'new' | 'all'

function deviceIcon(name: string): string {
  const n = name.toLowerCase()
  if (n.includes('iphone') || n.includes('android') || n.includes('galaxy') || n.includes('pixel')) return 'phone-portrait-outline'
  if (n.includes('macbook') || n.includes('laptop')) return 'laptop-outline'
  return 'desktop-outline'
}

function formatBytes(n: number): string {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)} GB`
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)} MB`
  if (n >= 1_000) return `${(n / 1_000).toFixed(0)} KB`
  return `${n} B`
}

export default function MainScreen({ navigation }: NativeStackScreenProps<RootStackParamList, 'Main'>) {
  const [selectedFiles, setSelectedFiles] = useState<PickedFile[]>([])
  const [devices, setDevices] = useState<DiscoveredDevice[]>([])
  const [trustedPeers, setTrustedPeers] = useState<TrustedPeer[]>([])
  const [selectedTargetId, setSelectedTargetId] = useState<string | null>(null)
  const [filter, setFilter] = useState<Filter>('all')
  const [error, setError] = useState<string | null>(null)
  const navigatedPeers = useRef(new Set<string>())

  useEffect(() => {
    setTrustedPeers(pairingManager.listTrustedPeers())
    const offDevices = discovery.onDevicesChanged(setDevices)

    const onSessions = (sessions: PeerSession[]) => {
      setTrustedPeers(pairingManager.listTrustedPeers())
      for (const s of sessions) {
        if (navigatedPeers.current.has(s.peerId)) continue
        if (s.state === 'awaitingConfirmation') {
          navigatedPeers.current.add(s.peerId)
          navigation.navigate('PairingConfirm', { peerId: s.peerId })
        } else if (s.state === 'sending' || s.state === 'receiving') {
          navigatedPeers.current.add(s.peerId)
          navigation.navigate('Transfer', { peerId: s.peerId })
        }
      }
    }
    const onError = (_peerId: string, message: string) => setError(message)
    pairingManager.on('sessionsChanged', onSessions)
    pairingManager.on('error', onError)
    return () => {
      offDevices()
      pairingManager.off('sessionsChanged', onSessions)
      pairingManager.off('error', onError)
    }
  }, [navigation])

  const deviceRows = useMemo<DeviceRowData[]>(() => {
    const trusted: DeviceRowData[] = trustedPeers.map((p) => ({
      identityId: p.id,
      name: p.name,
      icon: deviceIcon(p.name),
      online: devices.some((d) => d.identityId === p.id),
      meta: p.lastKnownHost,
      badge: 'Eşleşmiş',
    }))
    const untrusted: DeviceRowData[] = devices
      .filter((d) => !trustedPeers.some((p) => p.id === d.identityId))
      .map((d) => ({ identityId: d.identityId, name: d.name, icon: deviceIcon(d.name), online: true, meta: d.host, badge: 'Yeni' }))

    if (filter === 'trusted') return trusted
    if (filter === 'new') return untrusted
    return [...trusted, ...untrusted]
  }, [devices, trustedPeers, filter])

  const trustedCount = deviceRows.filter((d) => d.badge === 'Eşleşmiş').length

  async function addFiles() {
    const picked = await pickFiles()
    setSelectedFiles((prev) => [...prev, ...picked.filter((p) => !prev.some((e) => e.path === p.path))])
  }

  function removeFile(path: string) {
    setSelectedFiles((prev) => prev.filter((f) => f.path !== path))
  }

  async function transfer() {
    if (!selectedTargetId || selectedFiles.length === 0) return
    setError(null)
    try {
      const { peerId } = await pairingManager.startTransfer({ targetIdentityId: selectedTargetId, paths: selectedFiles.map((f) => f.path), conflictPolicy: ConflictPolicy.replace })
      navigatedPeers.current.add(peerId)
      navigation.navigate('PairingConfirm', { peerId })
      setSelectedFiles([])
      setSelectedTargetId(null)
    } catch (err) {
      setError(String(err))
    }
  }

  const canTransfer = !!selectedTargetId && selectedFiles.length > 0
  const totalBytes = selectedFiles.reduce((sum, f) => sum + (f.size ?? 0), 0)

  return (
    <GlassBackground>
      <View style={styles.safe}>
        <ScrollView contentContainerStyle={styles.scroll}>
          <View style={styles.header}>
            <View>
              <Text style={styles.title}>QuickShare</Text>
              <Text style={styles.dim}>Aynı ağdaki cihazlara hızlı aktarım</Text>
            </View>
            <View style={styles.avatar}>
              <GlassEdge r={22} />
              <Icon name="person-outline" size={20} color={colors.textSecondary} />
              <View style={styles.avatarDot} />
            </View>
          </View>

          {error && (
            <GlassCard borderColor={colors.danger} padding={14}>
              <Text style={styles.errorText}>{error}</Text>
            </GlassCard>
          )}

          <GlassCard tint="green" glow>
            <TouchableOpacity activeOpacity={0.85} onPress={addFiles}>
              <View style={styles.dropZone}>
                <Icon name="cloud-upload-outline" size={40} color={colors.green} />
                <Text style={styles.dropTitle}>Dosya veya klasör seç</Text>
                <Text style={styles.dim}>Belge, fotoğraf, video ve klasörler</Text>
              </View>
            </TouchableOpacity>

            {selectedFiles.length > 0 && (
              <>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 14 }} contentContainerStyle={{ gap: 10 }}>
                  {selectedFiles.map((f) => (
                    <View key={f.path} style={styles.chip}>
                      <FileTypeTile name={f.name} size={34} />
                      <View>
                        <Text style={styles.chipName} numberOfLines={1}>
                          {f.name}
                        </Text>
                        <Text style={styles.chipSize}>{formatBytes(f.size ?? 0)}</Text>
                      </View>
                      <TouchableOpacity onPress={() => removeFile(f.path)} hitSlop={8}>
                        <Icon name="close" size={16} color={colors.textMuted} />
                      </TouchableOpacity>
                    </View>
                  ))}
                </ScrollView>
                <Text style={styles.totalText}>
                  Toplam: <Text style={{ color: colors.green, fontWeight: '600' }}>{formatBytes(totalBytes)}</Text>
                </Text>
              </>
            )}
          </GlassCard>

          <View style={styles.rowBetween}>
            <Text style={styles.sectionLabel}>Cihazlar</Text>
            <SegmentedControl
              options={[
                { key: 'trusted', label: 'Güvenilir' },
                { key: 'new', label: 'Yeni' },
                { key: 'all', label: 'Tümü' },
              ]}
              value={filter}
              onChange={setFilter}
            />
          </View>

          {deviceRows.length === 0 && <Text style={styles.dim}>Ağda başka bir QuickShare cihazı bulunamadı</Text>}
          {deviceRows.slice(0, trustedCount).map((d) => (
            <DeviceRow key={d.identityId} device={d} selected={selectedTargetId === d.identityId} onPress={() => setSelectedTargetId(d.identityId)} />
          ))}
          {filter === 'all' && deviceRows.length > trustedCount && trustedCount > 0 && (
            <View style={styles.divider}>
              <View style={styles.dividerLine} />
              <Text style={styles.dividerText}>Yeni cihazlar</Text>
              <View style={styles.dividerLine} />
            </View>
          )}
          {deviceRows.slice(trustedCount).map((d) => (
            <DeviceRow key={d.identityId} device={d} selected={selectedTargetId === d.identityId} onPress={() => setSelectedTargetId(d.identityId)} />
          ))}

          <View style={{ height: 12 }} />
        </ScrollView>

        <View style={styles.bottomBar}>
          <GlassButton title="QR ile eşleştir" icon="qr-code-outline" onPress={() => navigation.navigate('Qr', { initialTab: 'show' })} style={{ flex: 0.42 }} />
          <GlassButton title="Aktar" icon="paper-plane-outline" variant="primary" disabled={!canTransfer} onPress={transfer} style={{ flex: 0.58 }} />
        </View>
      </View>
    </GlassBackground>
  )
}

const styles = StyleSheet.create({
  safe: { flex: 1, paddingTop: 60 },
  scroll: { paddingHorizontal: 24, gap: 24, paddingBottom: 110 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
  title: { color: colors.textPrimary, fontSize: 30, fontWeight: '700' },
  dim: { color: colors.textSecondary, fontSize: 13.5 },
  errorText: { color: colors.danger, fontSize: 13 },
  avatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: colors.glassFillSmall,
    borderWidth: 1,
    borderColor: colors.borderNormal,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarDot: { position: 'absolute', top: 2, right: 2, width: 10, height: 10, borderRadius: 5, backgroundColor: colors.green, borderWidth: 2, borderColor: colors.bgMain },
  dropZone: { borderWidth: 1.25, borderStyle: 'dashed', borderColor: 'rgba(112,240,150,0.55)', borderRadius: 20, paddingVertical: 30, alignItems: 'center', gap: 6, backgroundColor: 'rgba(74,222,128,0.04)' },
  dropTitle: { color: colors.textPrimary, fontSize: 18, fontWeight: '600', marginTop: 4 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: colors.glassFillSmall, borderWidth: 1, borderColor: colors.borderNormal, borderRadius: radius.small, padding: 10, minWidth: 150 },
  chipName: { color: colors.textPrimary, fontSize: 13, fontWeight: '600', maxWidth: 90 },
  chipSize: { color: colors.textMuted, fontSize: 11 },
  totalText: { color: colors.textSecondary, fontSize: 14, textAlign: 'center', marginTop: 12 },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  sectionLabel: { color: colors.textPrimary, fontSize: 21, fontWeight: '600' },
  divider: { flexDirection: 'row', alignItems: 'center', gap: 10, marginVertical: 4 },
  dividerLine: { flex: 1, height: 1, backgroundColor: colors.borderNormal },
  dividerText: { color: colors.textMuted, fontSize: 12 },
  bottomBar: { position: 'absolute', left: 24, right: 24, bottom: 28, flexDirection: 'row', gap: 10 },
})
