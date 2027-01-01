import React from 'react'
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native'
import Icon from '@react-native-vector-icons/ionicons'
import { colors, radius } from '../theme'
import GlassCard from './GlassCard'

export interface DeviceRowData {
  identityId: string
  name: string
  icon: string
  online: boolean
  meta: string
  badge: 'Eşleşmiş' | 'Yeni'
}

export default function DeviceRow({ device, selected, onPress }: { device: DeviceRowData; selected: boolean; onPress: () => void }) {
  const isNew = device.badge === 'Yeni'
  const accent = isNew ? colors.violet : colors.green

  return (
    <TouchableOpacity activeOpacity={0.85} onPress={onPress}>
      <GlassCard
        variant="standard"
        tint={selected ? 'green' : undefined}
        glow={selected}
        borderColor={selected ? colors.borderSelected : undefined}
        padding={14}
        style={{ marginBottom: 10 }}
      >
        <View style={styles.row}>
          <View style={styles.iconHolder}>
            <Icon name={device.icon as any} size={22} color={accent} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.name} numberOfLines={1}>
              {device.name}
            </Text>
            <View style={styles.metaRow}>
              <View style={[styles.dot, { backgroundColor: device.online ? colors.green : colors.textMuted }, isNew && { backgroundColor: colors.violet }]} />
              <Text style={styles.meta} numberOfLines={1}>
                {isNew ? 'Yeni bulundu' : device.online ? 'Çevrimiçi' : 'Çevrimdışı'}
              </Text>
            </View>
            <Text style={styles.metaSub} numberOfLines={1}>
              {device.meta}
            </Text>
          </View>
          <View style={[styles.badge, isNew ? styles.badgeNew : styles.badgeTrusted]}>
            <Text style={[styles.badgeText, { color: isNew ? colors.textSecondary : colors.textGreen }]}>{device.badge}</Text>
          </View>
          <View style={[styles.selector, selected && styles.selectorActive]}>{selected && <Icon name="checkmark" size={15} color="#0B1F12" />}</View>
        </View>
      </GlassCard>
    </TouchableOpacity>
  )
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  iconHolder: {
    width: 52,
    height: 52,
    borderRadius: radius.iconHolder,
    backgroundColor: 'rgba(255,255,255,0.06)',
    borderWidth: 1,
    borderColor: colors.borderNormal,
    alignItems: 'center',
    justifyContent: 'center',
  },
  name: { color: colors.textPrimary, fontSize: 16.5, fontWeight: '600' },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 3 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  meta: { color: colors.textSecondary, fontSize: 12.5 },
  metaSub: { color: colors.textMuted, fontSize: 12, marginTop: 1 },
  badge: { paddingVertical: 5, paddingHorizontal: 12, borderRadius: radius.pill },
  badgeTrusted: { backgroundColor: colors.greenMuted },
  badgeNew: { backgroundColor: 'rgba(255,255,255,0.08)' },
  badgeText: { fontSize: 12, fontWeight: '600' },
  selector: { width: 26, height: 26, borderRadius: 13, borderWidth: 1.5, borderColor: 'rgba(255,255,255,0.28)', alignItems: 'center', justifyContent: 'center' },
  selectorActive: { backgroundColor: colors.green, borderColor: colors.green },
})
