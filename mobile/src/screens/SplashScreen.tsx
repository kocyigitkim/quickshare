import React, { useEffect, useRef } from 'react'
import { View, Text, StyleSheet, Animated, Easing } from 'react-native'
import type { NativeStackScreenProps } from '@react-navigation/native-stack'
import Icon from '@react-native-vector-icons/ionicons'
import { colors, radius } from '../theme'
import GlassBackground from '../components/GlassBackground'
import GradientText from '../components/GradientText'
import { ensureStarted } from '../services/appState'
import type { RootStackParamList } from '../navigation/types'

export default function SplashScreen({ navigation }: NativeStackScreenProps<RootStackParamList, 'Splash'>) {
  const barAnim = useRef(new Animated.Value(0.15)).current

  useEffect(() => {
    Animated.loop(
      Animated.sequence([
        Animated.timing(barAnim, { toValue: 0.9, duration: 900, easing: Easing.inOut(Easing.ease), useNativeDriver: false }),
        Animated.timing(barAnim, { toValue: 0.15, duration: 700, easing: Easing.inOut(Easing.ease), useNativeDriver: false }),
      ]),
    ).start()

    const minDelay = new Promise<void>((resolve) => setTimeout(() => resolve(), 1100))
    Promise.all([ensureStarted(), minDelay]).then(() => navigation.replace('Main'))
  }, [navigation, barAnim])

  return (
    <GlassBackground>
      <View style={styles.container}>
        <View style={styles.spacerTop} />

        <View style={styles.iconOuter}>
          <View style={styles.iconGlow} />
          <View style={styles.iconHolder}>
            <Icon name="paper-plane-outline" size={50} color={colors.green} />
          </View>
        </View>

        <View style={{ height: 34 }} />

        <View style={styles.logoRow}>
          <Text style={[styles.logo, styles.logoWhite]}>Quick</Text>
          <GradientText style={styles.logo}>Share</GradientText>
        </View>
        <Text style={styles.subtitle}>Aynı ağda hızlı, güvenli dosya paylaşımı</Text>

        <View style={styles.pillRow}>
          <Pill icon="shield-checkmark-outline" label="Kurulum yok" />
          <Pill icon="person-outline" label="Hesap yok" />
          <Pill icon="cloud-offline-outline" label="Bulut yok" />
        </View>

        <View style={styles.spacerBottom} />

        <Text style={styles.loadingLabel}>Hazırlanıyor…</Text>
        <View style={styles.progressTrack}>
          <Animated.View style={[styles.progressFill, { width: barAnim.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] }) }]} />
        </View>
      </View>
    </GlassBackground>
  )
}

function Pill({ icon, label }: { icon: string; label: string }) {
  return (
    <View style={styles.pill}>
      <Icon name={icon as any} size={14} color={colors.green} />
      <Text style={styles.pillText}>{label}</Text>
    </View>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, alignItems: 'center', paddingHorizontal: 24, paddingTop: 90, paddingBottom: 56 },
  spacerTop: { flex: 1 },
  spacerBottom: { flex: 1 },
  iconOuter: { width: 100, height: 100, alignItems: 'center', justifyContent: 'center' },
  iconGlow: { position: 'absolute', width: 150, height: 150, borderRadius: 75, backgroundColor: colors.greenBase, opacity: 0.25, shadowColor: colors.greenBase, shadowOpacity: 0.8, shadowRadius: 40, shadowOffset: { width: 0, height: 0 } },
  iconHolder: {
    width: 108,
    height: 108,
    borderRadius: 30,
    backgroundColor: colors.glassFillStrong,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    alignItems: 'center',
    justifyContent: 'center',
  },
  logoRow: { flexDirection: 'row', alignItems: 'flex-end' },
  logo: { fontSize: 46, fontWeight: '800', letterSpacing: -1 },
  logoWhite: { color: colors.textPrimary },
  
  subtitle: { color: colors.textSecondary, fontSize: 16, marginTop: 10, textAlign: 'center' },
  pillRow: { flexDirection: 'row', gap: 8, marginTop: 24 },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 9,
    paddingHorizontal: 14,
    borderRadius: radius.pill,
    backgroundColor: colors.glassFillSmall,
    borderWidth: 1,
    borderColor: colors.borderNormal,
  },
  pillText: { color: colors.textSecondary, fontSize: 12.5, fontWeight: '500' },
  loadingLabel: { color: colors.textSecondary, fontSize: 14, marginBottom: 10 },
  progressTrack: { width: '70%', height: 4, borderRadius: 999, backgroundColor: 'rgba(255,255,255,0.06)', overflow: 'hidden' },
  progressFill: { height: '100%', borderRadius: 999, backgroundColor: colors.green },
})
