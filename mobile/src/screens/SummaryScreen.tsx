import React, { useEffect, useRef, useState } from 'react'
import { View, Text, TouchableOpacity, StyleSheet, Animated, Linking, Platform } from 'react-native'
import RNFetchBlob from 'react-native-blob-util'
import type { NativeStackScreenProps } from '@react-navigation/native-stack'
import Icon from '@react-native-vector-icons/ionicons'
import type { PeerSession } from '../shared/types'
import { colors, gradients, radius } from '../theme'
import { pairingManager } from '../services/appState'
import GlassBackground from '../components/GlassBackground'
import GlassEdge from '../components/GlassEdge'
import LinearGradient from 'react-native-linear-gradient'
import GlassCard from '../components/GlassCard'
import GlassButton from '../components/GlassButton'
import StatCard from '../components/StatCard'
import type { RootStackParamList } from '../navigation/types'

function formatBytes(n: number): string {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)} GB`
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)} MB`
  return `${(n / 1_000).toFixed(0)} KB`
}

function formatDuration(ms: number | null): string {
  if (ms === null) return '—'
  const totalSeconds = Math.round(ms / 1000)
  const m = Math.floor(totalSeconds / 60)
  const s = totalSeconds % 60
  return `${m}:${s.toString().padStart(2, '0')}`
}

export default function SummaryScreen({ navigation, route }: NativeStackScreenProps<RootStackParamList, 'Summary'>) {
  const { peerId } = route.params
  const [session] = useState<PeerSession | null>(() => pairingManager.listSessions().find((s) => s.peerId === peerId) ?? null)
  const scale = useRef(new Animated.Value(0.8)).current
  const opacity = useRef(new Animated.Value(0)).current

  useEffect(() => {
    Animated.parallel([
      Animated.spring(scale, { toValue: 1, useNativeDriver: true, friction: 6 }),
      Animated.timing(opacity, { toValue: 1, duration: 350, useNativeDriver: true }),
    ]).start()
  }, [scale, opacity])

  const p = session?.progress
  const errors = session?.errors ?? []
  const ok = errors.length === 0
  const durationMs = session?.durationMs ?? 0
  const avgSpeed = durationMs > 0 && p ? p.bytesTransferred / (durationMs / 1000) : 0

  function openFolder() {
    if (Platform.OS === 'ios') {
      Linking.openURL('shareddocuments://').catch(() => {})
    } else {
      RNFetchBlob.android.actionViewIntent(RNFetchBlob.fs.dirs.DocumentDir, 'resource/folder').catch(() => {})
    }
  }

  return (
    <GlassBackground>
      <View style={styles.safe}>
        <View style={styles.header}>
          <TouchableOpacity style={styles.backBtn} onPress={() => navigation.replace('Main')}>
            <GlassEdge r={22} />
            <Icon name="chevron-back" size={20} color={colors.textPrimary} />
          </TouchableOpacity>
          <Text style={styles.title}>Özet</Text>
          <View style={styles.avatar}>
            <GlassEdge r={22} />
            <Icon name="person-outline" size={18} color={colors.textSecondary} />
          </View>
        </View>

        <GlassCard variant="strong" tint="green" glow contentStyle={{ alignItems: 'center', gap: 8 }}>
          <Animated.View style={[styles.orbGlow, { transform: [{ scale }], opacity }]}>
            {ok ? (
              <LinearGradient colors={gradients.orb} start={{ x: 0.2, y: 0 }} end={{ x: 0.8, y: 1 }} style={styles.orb}>
                <Icon name="checkmark" size={46} color="#FFFFFF" />
              </LinearGradient>
            ) : (
              <View style={[styles.orb, { backgroundColor: 'rgba(248,113,113,0.2)' }]}>
                <Icon name="close" size={46} color={colors.danger} />
              </View>
            )}
            <View style={[styles.sparkle, { top: -6, left: -22 }]} />
            <View style={[styles.sparkle, { top: 18, right: -28, width: 5, height: 5 }]} />
            <View style={[styles.sparkle, { bottom: -4, right: -14, width: 3, height: 3 }]} />
          </Animated.View>
          <Text style={styles.successTitle}>{ok ? 'Aktarım tamamlandı' : 'Aktarım sorunlu tamamlandı'}</Text>
          <Text style={styles.dim}>{ok ? 'Tüm dosyalar başarıyla aktarıldı.' : `${errors.length} dosyada sorun oluştu.`}</Text>

          <View style={styles.statsGrid}>
            <StatCard icon="document-outline" value={String(p?.filesTransferred ?? 0)} label="dosya" />
            <StatCard icon="server-outline" value={formatBytes(p?.bytesTransferred ?? 0)} label="Toplam" />
            <StatCard icon="time-outline" value={formatDuration(session?.durationMs ?? null)} label="Süre" />
            <StatCard icon="speedometer-outline" value={`${(avgSpeed / 1_000_000).toFixed(1)} MB/s`} label="Ort. hız" />
          </View>
        </GlassCard>

        <GlassCard variant="small" tint={ok ? 'green' : undefined} glow={ok} borderColor={ok ? colors.borderSelected : colors.danger} contentStyle={styles.checksumRow}>
          <Icon name={ok ? 'shield-checkmark' : 'shield-outline'} size={19} color={ok ? colors.green : colors.danger} />
          <Icon name={ok ? 'checkmark' : 'close'} size={15} color={ok ? colors.textGreen : colors.danger} />
          <Text style={[styles.checksumText, { color: ok ? colors.textGreen : colors.danger }]}>{ok ? 'Checksum doğrulandı' : 'Checksum uyuşmuyor'}</Text>
        </GlassCard>

        <GlassCard>
          <Text style={styles.sectionLabel}>Sorunlar</Text>
          {ok ? (
            <View style={styles.problemsRow}>
              <View style={styles.checkCircle}>
                <Icon name="checkmark" size={20} color={colors.green} />
              </View>
              <View>
                <Text style={styles.problemsTitle}>0 sorun</Text>
                <Text style={styles.dim}>Sorun bulunamadı</Text>
              </View>
            </View>
          ) : (
            <View style={{ gap: 6, marginTop: 8 }}>
              {errors.map((e, i) => (
                <Text key={i} style={styles.errorItem} numberOfLines={2}>
                  • {e}
                </Text>
              ))}
            </View>
          )}
        </GlassCard>

        <View style={{ flex: 1 }} />

        <View style={styles.buttonRow}>
          <GlassButton title="Yeni aktarım" icon="refresh-outline" onPress={() => navigation.replace('Main')} style={{ flex: 0.46 }} />
          <GlassButton title="Klasörü Aç" icon="folder-outline" variant="primary" onPress={openFolder} style={{ flex: 0.54 }} />
        </View>
      </View>
    </GlassBackground>
  )
}

const styles = StyleSheet.create({
  safe: { flex: 1, paddingTop: 60, paddingHorizontal: 24, paddingBottom: 28, gap: 18 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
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
  title: { color: colors.textPrimary, fontSize: 22, fontWeight: '600' },
  orbGlow: { marginBottom: 8, shadowColor: '#4ADE80', shadowOpacity: 0.55, shadowRadius: 26, shadowOffset: { width: 0, height: 4 } },
  orb: { width: 96, height: 96, borderRadius: 48, alignItems: 'center', justifyContent: 'center' },
  sparkle: { position: 'absolute', width: 4, height: 4, borderRadius: 2, backgroundColor: colors.greenLight, opacity: 0.7 },
  successTitle: { color: colors.textPrimary, fontSize: 24, fontWeight: '700' },
  dim: { color: colors.textSecondary, fontSize: 13.5, textAlign: 'center' },
  statsGrid: { flexDirection: 'row', gap: 8, marginTop: 14, width: '100%' },
  checksumRow: { flexDirection: 'row', alignItems: 'center', gap: 8, justifyContent: 'center', paddingVertical: 18 },
  checksumText: { fontSize: 14.5, fontWeight: '600' },
  sectionLabel: { color: colors.textPrimary, fontSize: 17, fontWeight: '600', marginBottom: 10 },
  problemsRow: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  checkCircle: { width: 58, height: 58, borderRadius: 29, backgroundColor: 'rgba(255,255,255,0.06)', borderWidth: 1, borderColor: colors.borderNormal, alignItems: 'center', justifyContent: 'center' },
  problemsTitle: { color: colors.textGreen, fontSize: 16, fontWeight: '700' },
  errorItem: { color: colors.danger, fontSize: 12.5 },
  buttonRow: { flexDirection: 'row', gap: 10 },
})
