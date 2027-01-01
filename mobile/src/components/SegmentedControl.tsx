import React from 'react'
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native'
import Icon from '@react-native-vector-icons/ionicons'
import GlassEdge from './GlassEdge'
import { colors, radius } from '../theme'

export default function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  style,
  stretch = false,
}: {
  options: { key: T; label: string; icon?: string }[]
  value: T
  onChange: (v: T) => void
  style?: object
  stretch?: boolean
}) {
  return (
    <View style={[styles.wrap, style]}>
      <GlassEdge r={radius.pill} glints={['tl']} intensity={0.7} />
      {options.map((opt) => {
        const active = opt.key === value
        return (
          <TouchableOpacity
            key={opt.key}
            onPress={() => onChange(opt.key)}
            style={[styles.segment, stretch && styles.segmentStretch, active && styles.segmentActive]}
            activeOpacity={0.8}
          >
            {opt.icon && <Icon name={opt.icon as any} size={15} color={active ? colors.textGreen : colors.textMuted} />}
            <Text style={[styles.label, active && styles.labelActive]}>{opt.label}</Text>
          </TouchableOpacity>
        )
      })}
    </View>
  )
}

const styles = StyleSheet.create({
  wrap: { flexDirection: 'row', backgroundColor: colors.glassFillSmall, borderWidth: 1, borderColor: colors.borderNormal, borderRadius: radius.pill, padding: 3 },
  segment: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    paddingVertical: 7,
    paddingHorizontal: 14,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  segmentStretch: { flex: 1, paddingVertical: 12 },
  segmentActive: { backgroundColor: colors.greenMuted, borderColor: colors.borderGreenSoft },
  label: { color: colors.textSecondary, fontSize: 13, fontWeight: '600' },
  labelActive: { color: colors.textGreen },
})
