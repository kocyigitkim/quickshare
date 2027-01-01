import React from 'react'
import { TouchableOpacity, Text, StyleSheet, type StyleProp, type ViewStyle } from 'react-native'
import LinearGradient from 'react-native-linear-gradient'
import Icon from '@react-native-vector-icons/ionicons'
import GlassEdge from './GlassEdge'
import { colors, gradients, radius } from '../theme'

type Variant = 'primary' | 'secondary'

export default function GlassButton({
  title,
  onPress,
  disabled,
  variant = 'secondary',
  icon,
  style,
  textColor,
}: {
  title: string
  onPress: () => void
  disabled?: boolean
  variant?: Variant
  icon?: string
  style?: StyleProp<ViewStyle>
  textColor?: string
}) {
  if (variant === 'primary') {
    return (
      <TouchableOpacity disabled={disabled} activeOpacity={0.85} onPress={onPress} style={[styles.glow, disabled && styles.disabled, style]}>
        <LinearGradient colors={gradients.primaryButton} start={{ x: 0, y: 0 }} end={{ x: 0.6, y: 1.4 }} style={styles.fillPill}>
          {icon && <Icon name={icon as any} size={19} color="#FFFFFF" style={{ marginRight: 8 }} />}
          <Text style={styles.primaryText}>{title}</Text>
          <GlassEdge r={radius.pill} glints={['tl']} intensity={0.9} />
        </LinearGradient>
      </TouchableOpacity>
    )
  }

  return (
    <TouchableOpacity disabled={disabled} activeOpacity={0.85} onPress={onPress} style={[styles.pill, styles.secondary, disabled && styles.disabled, style]}>
      {icon && <Icon name={icon as any} size={18} color={textColor ?? colors.textPrimary} style={{ marginRight: 8 }} />}
      <Text style={[styles.secondaryText, textColor ? { color: textColor } : null]}>{title}</Text>
      <GlassEdge r={radius.pill} glints={['tl']} />
    </TouchableOpacity>
  )
}

const styles = StyleSheet.create({
  pill: { borderRadius: radius.pill, height: 58, overflow: 'hidden' },
  glow: {
    borderRadius: radius.pill,
    height: 58,
    shadowColor: '#4ADE80',
    shadowOpacity: 0.45,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 4 },
  },
  fillPill: {
    flex: 1,
    borderRadius: radius.pill,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 20,
    overflow: 'hidden',
  },
  secondary: {
    backgroundColor: colors.glassFill,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 20,
  },
  primaryText: { color: '#FFFFFF', fontWeight: '700', fontSize: 17 },
  secondaryText: { color: colors.textPrimary, fontWeight: '600', fontSize: 16 },
  disabled: { opacity: 0.4 },
})
