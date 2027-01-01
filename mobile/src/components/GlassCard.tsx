import React from 'react'
import { View, StyleSheet, type ViewStyle, type StyleProp } from 'react-native'
import { BlurView } from '@react-native-community/blur'
import LinearGradient from 'react-native-linear-gradient'
import GlassEdge from './GlassEdge'
import { colors, radius } from '../theme'

type Variant = 'standard' | 'strong' | 'small'

const VARIANT_FILL: Record<Variant, string> = {
  standard: colors.glassFill,
  strong: colors.glassFillStrong,
  small: colors.glassFillSmall,
}
const VARIANT_BLUR: Record<Variant, number> = { standard: 28, strong: 34, small: 20 }
const VARIANT_RADIUS: Record<Variant, number> = { standard: radius.card, strong: radius.large, small: radius.small }

export default function GlassCard({
  children,
  style,
  contentStyle,
  variant = 'standard',
  borderColor,
  dashed = false,
  padding,
  tint,
  glow = false,
}: {
  children: React.ReactNode
  style?: StyleProp<ViewStyle>
  contentStyle?: StyleProp<ViewStyle>
  variant?: Variant
  borderColor?: string
  dashed?: boolean
  padding?: number
  tint?: 'green'
  glow?: boolean
}) {
  const r = VARIANT_RADIUS[variant]
  const border = borderColor ?? (tint === 'green' ? colors.borderGreenSoft : colors.borderNormal)
  return (
    <View style={[glow && styles.glow, style]}>
      <View style={{ borderRadius: r, overflow: 'hidden', flexGrow: 1 }}>
        <BlurView style={styles.fill} blurType="dark" blurAmount={VARIANT_BLUR[variant]} reducedTransparencyFallbackColor={colors.bgMain} />
        <View style={[styles.fill, { backgroundColor: VARIANT_FILL[variant], borderRadius: r }]} />
        {tint === 'green' && (
          <LinearGradient
            colors={[colors.greenTint, 'rgba(74,222,128,0.02)', 'rgba(74,222,128,0)']}
            start={{ x: 0, y: 0 }}
            end={{ x: 0.9, y: 1 }}
            style={[styles.fill, { borderRadius: r }]}
          />
        )}
        <View
          style={[
            styles.fill,
            {
              borderRadius: r,
              borderWidth: dashed ? 1.25 : 1,
              borderColor: border,
              borderStyle: dashed ? 'dashed' : 'solid',
            },
          ]}
        />
        <GlassEdge r={r} sheen={!dashed} glints={dashed ? ['tl'] : ['tl', 'br']} intensity={0.8} />
        <View style={[padding !== undefined ? { padding, flexGrow: 1 } : styles.content, contentStyle]}>{children}</View>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  fill: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
  content: { padding: 20, flexGrow: 1 },
  glow: { shadowColor: '#4ADE80', shadowOpacity: 0.22, shadowRadius: 22, shadowOffset: { width: 0, height: 0 } },
})
