import React, { useEffect, useState } from 'react'
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native'
import type { NativeStackScreenProps } from '@react-navigation/native-stack'
import Icon from '@react-native-vector-icons/ionicons'
import type { PeerSession } from '../shared/types'
import { colors, radius } from '../theme'
import { pairingManager } from '../services/appState'
import GlassBackground from '../components/GlassBackground'
import GlassEdge from '../components/GlassEdge'
import GlassCard from '../components/GlassCard'
import GlassButton from '../components/GlassButton'
import CircularProgress from '../components/CircularProgress'
import StatCard from '../components/StatCard'
import ChannelBar from '../components/ChannelBar'
import FileTypeTile from '../components/FileTypeTile'
import type { RootStackParamList } from '../navigation/types'

function formatBytes(n: number): string {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)} GB`
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)} MB`
  if (n >= 1_000) return `${(n / 1_000).toFixed(0)} KB`
  return `${n} B`
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '—:—'
  const m = Math.floor(seconds / 60)
  const s = Math.floor(seconds % 60)
  return `${m}:${s.toString().padStart(2, '0')}`
}

export default function TransferScreen({ navigation, route }: NativeStackScreenProps<RootStackParamList, 'Transfer'>) {
  const { peerId } = route.params
  const [session, setSession] = useState<PeerSession | null>(() => pairingManager.listSessions().find((s) => s.peerId === peerId) ?? null)

  useEffect(() => {
    const onSessions = (sessions: PeerSession[]) => {
      const s = sessions.find((x) => x.peerId === peerId)
      if (!s) return
      setSession(s)
      if (s.state === 'closed' || s.state === 'failed') navigation.replace('Summary', { peerId })
    }
    pairingManager.on('sessionsChanged', onSessions)
    return () => { pairingManager.off('sessionsChanged', onSessions) }
  }, [peerId, navigation])

  const p = session?.progress
  const percent = p ? Math.min(100, (p.bytesTransferred / Math.max(p.totalBytes, 1)) * 100) : 0
  const remaining = p && p.bytesPerSecond > 0 ? (p.totalBytes - p.bytesTransferred) / p.bytesPerSecond : NaN
  const fileName = p?.currentPath?.split('/').pop() ?? '—'

  return (
    <GlassBackground>
      <View style={styles.safe}>
        <TouchableOpacity style={styles.backBtn} onPress={() => navigation.navigate('Main')}>
          <GlassEdge r={22} />
          <Icon name="chevron-back" size={20} color={colors.textPrimary} />
        </TouchableOpacity>
        <View style={styles.header}>
          <View>
            <Text style={styles.title}>Aktarım</Text>
            <View style={styles.statusChip}>
              <View style={styles.dot} />
              <Text style={styles.statusText}>Devam ediyor</Text>
            </View>
          </View>
          <View style={styles.avatar}>
            <GlassEdge r={22} />
            <Icon name="person-outline" size={18} color={colors.textSecondary} />
            <View style={styles.avatarDot} />
          </View>
        </View>

        <GlassCard variant="strong" tint="green" glow>
          <View style={styles.topRow}>
            <CircularProgress percent={percent} />
            <View style={{ flex: 1, gap: 6 }}>
              <Text style={styles.percentLabel}>%{Math.round(percent)} tamamlandı</Text>
              <View style={styles.fileRow}>
                <FileTypeTile name={fileName} size={34} />
                <View style={{ flex: 1 }}>
                  <Text style={styles.fileName} numberOfLines={1}>
                    {fileName}
                  </Text>
                  <Text style={styles.dim}>
                    Dosya {Math.min((p?.filesTransferred ?? 0) + 1, p?.totalFiles ?? 0)} / {p?.totalFiles ?? 0}
                  </Text>
                </View>
              </View>
            </View>
          </View>

          <View style={styles.progressTrack}>
            <View style={[styles.progressFill, { width: `${percent}%` }]} />
          </View>

          <View style={styles.statsGrid}>
            <StatCard icon="folder-outline" value={formatBytes(p?.totalBytes ?? 0)} label="Toplam" labelFirst />
            <StatCard icon="speedometer-outline" value={`${((p?.bytesPerSecond ?? 0) / 1_000_000).toFixed(1)} MB/s`} label="Hız" labelFirst />
            <StatCard icon="time-outline" value={formatDuration(remaining)} label="Kalan süre" labelFirst />
            <StatCard icon="laptop-outline" value={session?.peerName || '—'} label="Hedef" valueColor={colors.green} labelFirst />
          </View>
        </GlassCard>

        <Text style={styles.sectionLabel}>Paralel TCP Kanalları (4)</Text>
        <GlassCard>
          {(p?.channelBytes ?? [0, 0, 0, 0]).map((bytes, i, channels) => (
            <ChannelBar key={i} label={`Kanal ${i + 1}`} percent={(bytes / Math.max((p?.totalBytes ?? 0) / channels.length, 1)) * 100} />
          ))}
        </GlassCard>

        <GlassCard variant="small" contentStyle={styles.shaRow}>
          <Icon name="shield-outline" size={18} color={colors.textSecondary} />
          <View style={{ flex: 1 }}>
            <Text style={styles.shaTitle}>SHA-256 doğrulama</Text>
            <Text style={styles.dim}>Aktarım sonunda yapılacak</Text>
          </View>
          <Icon name="chevron-forward" size={16} color={colors.textMuted} />
        </GlassCard>

        <View style={{ flex: 1 }} />
        <GlassButton title="İptal Et" onPress={() => pairingManager.cancelTransfer(peerId)} />
      </View>
    </GlassBackground>
  )
}

const styles = StyleSheet.create({
  safe: { flex: 1, paddingTop: 58, paddingHorizontal: 24, paddingBottom: 28, gap: 16 },
  header: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between' },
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
  avatarDot: { position: 'absolute', top: 2, right: 2, width: 9, height: 9, borderRadius: 5, backgroundColor: colors.green, borderWidth: 2, borderColor: colors.bgMain },
  backBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: colors.glassFillSmall,
    borderWidth: 1,
    borderColor: colors.borderNormal,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { color: colors.textPrimary, fontSize: 30, fontWeight: '700' },
  statusChip: { flexDirection: 'row', alignItems: 'center', gap: 7, marginTop: 8, alignSelf: 'flex-start', backgroundColor: 'rgba(255,255,255,0.06)', borderWidth: 1, borderColor: colors.borderNormal, borderRadius: 999, paddingVertical: 6, paddingHorizontal: 12 },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: colors.green },
  statusText: { color: colors.textSecondary, fontSize: 13, fontWeight: '600' },
  topRow: { flexDirection: 'row', alignItems: 'center', gap: 18, marginBottom: 16 },
  percentLabel: { color: colors.textPrimary, fontSize: 19, fontWeight: '600' },
  fileRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  fileName: { color: colors.textPrimary, fontSize: 14, fontWeight: '600' },
  dim: { color: colors.textMuted, fontSize: 12 },
  progressTrack: { height: 8, borderRadius: 999, backgroundColor: 'rgba(255,255,255,0.1)', overflow: 'hidden', marginBottom: 16 },
  progressFill: { height: '100%', borderRadius: 999, backgroundColor: colors.green },
  statsGrid: { flexDirection: 'row', gap: 8 },
  sectionLabel: { color: colors.textPrimary, fontSize: 17, fontWeight: '600' },
  shaRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  shaTitle: { color: colors.textPrimary, fontSize: 14.5, fontWeight: '600' },
})
