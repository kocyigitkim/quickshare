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
import GradientText from '../components/GradientText'
import type { RootStackParamList } from '../navigation/types'

export default function PairingConfirmScreen({ navigation, route }: NativeStackScreenProps<RootStackParamList, 'PairingConfirm'>) {
  const { peerId } = route.params
  const [session, setSession] = useState<PeerSession | null>(() => pairingManager.listSessions().find((s) => s.peerId === peerId) ?? null)

  useEffect(() => {
    const onSessions = (sessions: PeerSession[]) => {
      const s = sessions.find((x) => x.peerId === peerId)
      if (!s) return
      setSession(s)
      if (s.state === 'sending' || s.state === 'receiving') navigation.replace('Transfer', { peerId })
      else if (s.state === 'failed' || s.state === 'closed') navigation.replace('Main')
    }
    pairingManager.on('sessionsChanged', onSessions)
    return () => { pairingManager.off('sessionsChanged', onSessions) }
  }, [peerId, navigation])

  const isSender = session?.direction === 'send'

  return (
    <GlassBackground>
      <View style={styles.safe}>
        <View style={styles.header}>
          <TouchableOpacity style={styles.backBtn} onPress={() => navigation.goBack()}>
            <GlassEdge r={22} />
            <Icon name="chevron-back" size={20} color={colors.textPrimary} />
          </TouchableOpacity>
          <Text style={styles.title}>Eşleşme Onayı</Text>
        </View>

        <GlassCard variant="strong" tint="green" glow contentStyle={styles.mainCard}>
          <View style={styles.shieldOuter}>
            <View style={styles.shieldRing} />
            <View style={styles.shieldHolder}>
              <Icon name="shield-outline" size={40} color={colors.green} />
              <Icon name="lock-closed" size={15} color={colors.green} style={styles.lockOverlay} />
            </View>
          </View>

          <Text style={styles.question}>Her iki cihazda da aynı{'\n'}kod görünüyor mu?</Text>
          <Text style={styles.dim}>Aynı kodu görüyorsanız cihazlarınızı{'\n'}güvenle eşleştirebilirsiniz.</Text>

          <GradientText style={styles.code}>
            {session?.pairingCode ? `${session.pairingCode.slice(0, 3)}  ${session.pairingCode.slice(3)}` : '——  ——'}
          </GradientText>

          <View style={styles.deviceRow}>
            <Icon name="phone-portrait-outline" size={18} color={colors.textSecondary} />
            <Text style={styles.deviceName}>Bu cihaz</Text>
            <View style={styles.roleBadge}>
              <Text style={styles.roleText}>{isSender ? 'Gönderici' : 'Alıcı'}</Text>
            </View>
            <View style={styles.dot} />
          </View>

          <Icon name="ellipsis-vertical" size={16} color={colors.textMuted} style={{ alignSelf: 'center' }} />

          <View style={styles.deviceRow}>
            <Icon name="laptop-outline" size={18} color={colors.textSecondary} />
            <Text style={styles.deviceName} numberOfLines={1}>
              {session?.peerName || '…'}
            </Text>
            <View style={styles.roleBadge}>
              <Text style={styles.roleText}>{isSender ? 'Alıcı' : 'Gönderici'}</Text>
            </View>
            <View style={styles.dot} />
          </View>

          <View style={styles.securityRow}>
            <Icon name="shield-outline" size={16} color={colors.textMuted} />
            <Text style={styles.securityText}>İlk eşleşmeden sonra bu cihaz güvenilir olarak kaydedilir.</Text>
          </View>
        </GlassCard>

        <View style={styles.buttonRow}>
          <GlassButton title="Reddet" onPress={() => pairingManager.rejectPairing(peerId)} style={{ flex: 0.42 }} />
          <GlassButton title="Eşleşiyor, Onayla" variant="primary" onPress={() => pairingManager.confirmPairing(peerId)} style={{ flex: 0.58 }} />
        </View>
      </View>
    </GlassBackground>
  )
}

const styles = StyleSheet.create({
  safe: { flex: 1, paddingTop: 60, paddingHorizontal: 24, justifyContent: 'space-between', paddingBottom: 28 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 14, marginBottom: 20 },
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
  title: { color: colors.textPrimary, fontSize: 26, fontWeight: '600' },
  mainCard: { alignItems: 'center', gap: 14, paddingVertical: 26 },
  shieldOuter: { width: 92, height: 92, alignItems: 'center', justifyContent: 'center', marginBottom: 4 },
  shieldRing: { position: 'absolute', width: 92, height: 92, borderRadius: 46, borderWidth: 1, borderColor: 'rgba(52,211,153,0.2)' },
  lockOverlay: { position: 'absolute', top: 30, alignSelf: 'center' },
  shieldHolder: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: colors.glassFillStrong,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    alignItems: 'center',
    justifyContent: 'center',
  },
  question: { color: colors.textPrimary, fontSize: 25, fontWeight: '600', textAlign: 'center', lineHeight: 31 },
  dim: { color: colors.textSecondary, fontSize: 14, textAlign: 'center', lineHeight: 19 },
  code: { fontSize: 62, fontWeight: '700', letterSpacing: 2, marginVertical: 10, color: colors.green },
  deviceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    width: '100%',
    backgroundColor: colors.glassFillSmall,
    borderWidth: 1,
    borderColor: colors.borderNormal,
    borderRadius: radius.small,
    paddingVertical: 14,
    paddingHorizontal: 16,
  },
  deviceName: { color: colors.textPrimary, fontSize: 15, fontWeight: '600', flex: 1 },
  roleBadge: { backgroundColor: colors.greenMuted, borderRadius: radius.pill, paddingVertical: 4, paddingHorizontal: 10 },
  roleText: { color: colors.textGreen, fontSize: 12, fontWeight: '600' },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: colors.green },
  securityRow: { flexDirection: 'row', alignItems: 'center', gap: 10, width: '100%', paddingTop: 10 },
  securityText: { color: colors.textMuted, fontSize: 12.5, flex: 1, lineHeight: 17 },
  buttonRow: { flexDirection: 'row', gap: 10, marginTop: 20 },
})
