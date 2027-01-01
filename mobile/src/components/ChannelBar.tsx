import React from 'react'
import { View, Text, StyleSheet } from 'react-native'
import Icon from '@react-native-vector-icons/ionicons'
import { colors } from '../theme'

export default function ChannelBar({ label, percent }: { label: string; percent: number }) {
  return (
    <View style={styles.row}>
      <Icon name="wifi-outline" size={16} color={colors.green} style={{ width: 22 }} />
      <Text style={styles.label}>{label}</Text>
      <View style={styles.track}>
        <View style={[styles.fill, { width: `${Math.min(100, Math.max(0, percent))}%` }]} />
      </View>
      <Text style={styles.percent}>{Math.round(Math.min(100, Math.max(0, percent)))}%</Text>
    </View>
  )
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8 },
  label: { color: colors.textSecondary, fontSize: 13.5, width: 62 },
  track: { flex: 1, height: 9, borderRadius: 999, backgroundColor: 'rgba(255,255,255,0.09)', overflow: 'hidden' },
  fill: {
    height: '100%',
    borderRadius: 999,
    backgroundColor: colors.green,
    shadowColor: colors.green,
    shadowOpacity: 0.6,
    shadowRadius: 5,
    shadowOffset: { width: 0, height: 0 },
  },
  percent: { color: colors.textPrimary, fontSize: 13, width: 40, textAlign: 'right' },
})
