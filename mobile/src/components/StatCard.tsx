import React from 'react'
import { View, Text, StyleSheet } from 'react-native'
import Icon from '@react-native-vector-icons/ionicons'
import { colors } from '../theme'
import GlassCard from './GlassCard'

export default function StatCard({
  icon,
  value,
  label,
  valueColor,
  labelFirst = false,
  style,
}: {
  icon: string
  value: string
  label: string
  valueColor?: string
  labelFirst?: boolean
  style?: object
}) {
  const valueEl = (
    <Text style={[styles.value, valueColor ? { color: valueColor } : null]} numberOfLines={2} adjustsFontSizeToFit>
      {value}
    </Text>
  )
  const labelEl = (
    <Text style={styles.label} numberOfLines={1}>
      {label}
    </Text>
  )
  return (
    <GlassCard variant="small" style={[styles.card, style]} padding={12} contentStyle={styles.inner}>
      <Icon name={icon as any} size={22} color={colors.green} />
      {labelFirst ? (
        <>
          {labelEl}
          {valueEl}
        </>
      ) : (
        <>
          {valueEl}
          {labelEl}
        </>
      )}
    </GlassCard>
  )
}

const styles = StyleSheet.create({
  card: { flex: 1 },
  inner: { alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 16 },
  value: { color: colors.textPrimary, fontSize: 16, fontWeight: '700', textAlign: 'center' },
  label: { color: colors.textMuted, fontSize: 11.5 },
})
