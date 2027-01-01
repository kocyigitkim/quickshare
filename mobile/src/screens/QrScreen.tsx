import React, { useEffect, useRef, useState } from 'react'
import { View, Text, TouchableOpacity, StyleSheet, Platform, PermissionsAndroid, Animated, Easing } from 'react-native'
import type { NativeStackScreenProps } from '@react-navigation/native-stack'
import { Camera } from 'react-native-camera-kit'
import QRCode from 'react-native-qrcode-svg'
import Icon from '@react-native-vector-icons/ionicons'
import { colors, radius } from '../theme'
import { pairingManager, discovery } from '../services/appState'
import { buildQrPayload, parseQrPayload } from '../services/qrPairing'
import type { QrPairingPayload } from '../shared/types'
import GlassBackground from '../components/GlassBackground'
import GlassEdge from '../components/GlassEdge'
import GlassCard from '../components/GlassCard'
import GlassButton from '../components/GlassButton'
import SegmentedControl from '../components/SegmentedControl'
import type { RootStackParamList } from '../navigation/types'

type Tab = 'show' | 'scan'
const VALIDITY_SECONDS = 10 * 60

function formatCountdown(seconds: number): string {
  const m = Math.floor(seconds / 60)
  const s = seconds % 60
  return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')} dakika`
}

export default function QrScreen({ navigation, route }: NativeStackScreenProps<RootStackParamList, 'Qr'>) {
  const [tab, setTab] = useState<Tab>(route.params?.initialTab ?? 'show')
  const [payload, setPayload] = useState<QrPairingPayload | null>(null)
  const [secondsLeft, setSecondsLeft] = useState(VALIDITY_SECONDS)
  const [cameraReady, setCameraReady] = useState(false)
  const scannedRef = useRef(false)
  const beamAnim = useRef(new Animated.Value(0)).current

  useEffect(() => {
    buildQrPayload(pairingManager.identity).then(setPayload)
  }, [])

  useEffect(() => {
    const t = setInterval(() => setSecondsLeft((s) => Math.max(0, s - 1)), 1000)
    return () => clearInterval(t)
  }, [])

  useEffect(() => {
    if (tab !== 'scan') return
    scannedRef.current = false
    requestCameraPermission().then(setCameraReady)
    Animated.loop(
      Animated.sequence([
        Animated.timing(beamAnim, { toValue: 1, duration: 1250, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
        Animated.timing(beamAnim, { toValue: 0, duration: 1250, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
      ]),
    ).start()
  }, [tab, beamAnim])

  function handleScan(code: string) {
    if (scannedRef.current) return
    const parsed = parseQrPayload(code)
    if (!parsed) return
    scannedRef.current = true
    discovery.addKnownDevice({ identityId: parsed.identityId, name: parsed.deviceName, host: parsed.host, controlPort: parsed.controlPort, lastSeenMs: Date.now() })
    navigation.navigate('Main')
  }

  function refreshCode() {
    setSecondsLeft(VALIDITY_SECONDS)
    buildQrPayload(pairingManager.identity).then(setPayload)
  }

  return (
    <GlassBackground>
      <View style={styles.safe}>
        <View style={styles.header}>
          <TouchableOpacity style={styles.iconBtn} onPress={() => navigation.goBack()}>
            <GlassEdge r={22} />
            <Icon name="chevron-back" size={20} color={colors.textPrimary} />
          </TouchableOpacity>
          <View style={{ flex: 1 }}>
            <Text style={styles.title}>QR ile Eşleştir</Text>
          </View>
          {tab === 'scan' && (
            <View style={styles.iconBtn}>
              <GlassEdge r={22} />
              <Icon name="information-circle-outline" size={20} color={colors.textSecondary} />
            </View>
          )}
        </View>
        <Text style={styles.subtitle}>
          {tab === 'show' ? 'Karşı cihazla bağlantı kurmak için kodunuzu paylaşın.' : 'Karşı cihazın QR kodunu çerçeve içine hizalayın.'}
        </Text>

        <SegmentedControl
          style={styles.segmented}
          stretch
          options={[
            { key: 'show', label: 'Kodumu Göster', icon: 'qr-code-outline' },
            { key: 'scan', label: 'Tara', icon: 'scan-outline' },
          ]}
          value={tab}
          onChange={setTab}
        />

        {tab === 'show' ? (
          <>
            <GlassCard dashed tint="green" glow borderColor="rgba(112,240,150,0.5)" contentStyle={{ alignItems: 'center', gap: 12 }}>
              <View style={styles.phoneTile}>
                <GlassEdge r={26} />
                <Icon name="phone-portrait-outline" size={22} color={colors.green} />
              </View>
              <Text style={styles.deviceName}>Bu cihaz</Text>
              {payload ? (
                <View style={styles.qrBox}>
                  <QRCode value={JSON.stringify(payload)} size={190} backgroundColor="#fff" color="#000" />
                </View>
              ) : (
                <View style={[styles.qrBox, styles.qrPlaceholder]}>
                  <Text style={styles.dim}>IP bulunamadı</Text>
                </View>
              )}
              <Text style={[styles.dim, { textAlign: 'center' }]}>Karşı cihaz bu kodu tarayarak{'\n'}sizi listesine ekler.</Text>
            </GlassCard>

            <GlassCard padding={0}>
              <InfoRow icon="person-outline" label="Cihaz Takma Adı" value={pairingManager.identity.deviceName} trailingIcon="pencil-outline" />
              <Separator />
              <InfoRow icon="wifi-outline" label="Bağlantı" value={payload?.host ?? '—'} chip={payload ? '5 GHz' : undefined} />
              <Separator />
              <InfoRow icon="time-outline" label="Eşleştirme Geçerliliği" value={formatCountdown(secondsLeft)} chip="Geçici" />
            </GlassCard>

            <GlassButton title="Kodu Yenile" icon="refresh-outline" onPress={refreshCode} textColor={colors.green} style={styles.refreshBtn} />
          </>
        ) : (
          <>
            <GlassCard variant="strong" padding={0} style={styles.cameraCard}>
              {cameraReady ? (
                <View style={{ flex: 1 }}>
                  <Camera style={{ flex: 1 }} scanBarcode onReadCode={(e) => handleScan(e.nativeEvent.codeStringValue)} />
                  <View pointerEvents="none" style={styles.scanOverlay}>
                    <View style={[styles.corner, styles.cornerTL]} />
                    <View style={[styles.corner, styles.cornerTR]} />
                    <View style={[styles.corner, styles.cornerBL]} />
                    <View style={[styles.corner, styles.cornerBR]} />
                    <Animated.View
                      style={[
                        styles.beam,
                        {
                          transform: [{ translateY: beamAnim.interpolate({ inputRange: [0, 1], outputRange: [20, 260] }) }],
                        },
                      ]}
                    />
                  </View>
                </View>
              ) : (
                <View style={styles.center}>
                  <Text style={styles.dim}>Kamera izni gerekiyor</Text>
                </View>
              )}
            </GlassCard>

            <GlassCard variant="small" contentStyle={styles.permRow}>
              <View style={[styles.infoTile, cameraReady && { backgroundColor: colors.greenMuted, borderColor: colors.borderGreenSoft }]}>
                <Icon name={cameraReady ? 'shield-checkmark' : 'shield-checkmark-outline'} size={19} color={cameraReady ? colors.green : colors.textMuted} />
              </View>
              <View style={{ flex: 1 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <Text style={styles.permTitle}>Kamera izni {cameraReady ? 'verildi' : 'bekleniyor'}</Text>
                  {cameraReady && <View style={styles.dot} />}
                </View>
                <Text style={styles.dim}>QR kod tarama için kamera kullanılıyor.</Text>
              </View>
              <Icon name="chevron-forward" size={16} color={colors.textMuted} />
            </GlassCard>

            <GlassCard variant="small" contentStyle={styles.permRow}>
              <View style={[styles.infoTile, { backgroundColor: colors.violetMuted, borderColor: 'rgba(139,124,240,0.35)' }]}>
                <Icon name="image-outline" size={19} color={colors.violetText} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.permTitle}>Fotoğraflardan seç</Text>
                <Text style={styles.dim}>Cihazınızdaki QR kodunu seçin.</Text>
              </View>
              <Icon name="chevron-forward" size={16} color={colors.textMuted} />
            </GlassCard>
          </>
        )}
      </View>
    </GlassBackground>
  )
}

function InfoRow({ icon, label, value, trailingIcon, chip }: { icon: string; label: string; value: string; trailingIcon?: string; chip?: string }) {
  return (
    <View style={styles.infoRow}>
      <View style={styles.infoTile}>
        <Icon name={icon as any} size={19} color={colors.green} />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={styles.dim}>{label}</Text>
        <Text style={styles.infoValue} numberOfLines={1}>
          {value}
        </Text>
      </View>
      {chip && (
        <View style={styles.chip}>
          <Text style={styles.chipText}>{chip}</Text>
        </View>
      )}
      {trailingIcon && <Icon name={trailingIcon as any} size={16} color={colors.textMuted} />}
    </View>
  )
}

function Separator() {
  return <View style={styles.separator} />
}

async function requestCameraPermission(): Promise<boolean> {
  if (Platform.OS !== 'android') return true
  const granted = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.CAMERA)
  return granted === PermissionsAndroid.RESULTS.GRANTED
}

const styles = StyleSheet.create({
  safe: { flex: 1, paddingTop: 60, paddingHorizontal: 24, paddingBottom: 28, gap: 16 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  iconBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: colors.glassFillSmall,
    borderWidth: 1,
    borderColor: colors.borderNormal,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { color: colors.textPrimary, fontSize: 24, fontWeight: '600', textAlign: 'center' },
  subtitle: { color: colors.textSecondary, fontSize: 13.5, textAlign: 'center', marginTop: -8 },
  segmented: { alignSelf: 'stretch', justifyContent: 'center' },
  dim: { color: colors.textSecondary, fontSize: 12.5 },
  deviceName: { color: colors.textPrimary, fontSize: 17, fontWeight: '700' },
  phoneTile: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: 'rgba(74,222,128,0.1)',
    borderWidth: 1,
    borderColor: colors.borderGreenSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  infoTile: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: 'rgba(255,255,255,0.06)',
    borderWidth: 1,
    borderColor: colors.borderNormal,
    alignItems: 'center',
    justifyContent: 'center',
  },
  qrBox: { padding: 14, backgroundColor: '#fff', borderRadius: 20, borderWidth: 2, borderColor: 'rgba(140,235,166,0.9)', shadowColor: '#4ADE80', shadowOpacity: 0.5, shadowRadius: 16, shadowOffset: { width: 0, height: 0 } },
  qrPlaceholder: { width: 190, height: 190, alignItems: 'center', justifyContent: 'center' },
  infoRow: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 16 },
  infoValue: { color: colors.textPrimary, fontSize: 15, fontWeight: '600', marginTop: 2 },
  separator: { height: 1, backgroundColor: colors.borderNormal, marginHorizontal: 16 },
  chip: { backgroundColor: colors.greenMuted, borderRadius: radius.pill, paddingVertical: 4, paddingHorizontal: 10 },
  chipText: { color: colors.textGreen, fontSize: 11.5, fontWeight: '600' },
  refreshBtn: { alignSelf: 'center', backgroundColor: 'transparent', borderWidth: 0, height: 44 },
  cameraCard: { flex: 1, overflow: 'hidden' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  scanOverlay: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, margin: 28 },
  corner: { position: 'absolute', width: 34, height: 34, borderColor: colors.green },
  cornerTL: { top: 0, left: 0, borderLeftWidth: 3, borderTopWidth: 3, borderTopLeftRadius: 12 },
  cornerTR: { top: 0, right: 0, borderRightWidth: 3, borderTopWidth: 3, borderTopRightRadius: 12 },
  cornerBL: { bottom: 0, left: 0, borderLeftWidth: 3, borderBottomWidth: 3, borderBottomLeftRadius: 12 },
  cornerBR: { bottom: 0, right: 0, borderRightWidth: 3, borderBottomWidth: 3, borderBottomRightRadius: 12 },
  beam: { position: 'absolute', left: 0, right: 0, height: 2, backgroundColor: colors.green, shadowColor: colors.green, shadowOpacity: 0.8, shadowRadius: 6 },
  permRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  permTitle: { color: colors.textPrimary, fontSize: 14, fontWeight: '600' },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: colors.green },
})
