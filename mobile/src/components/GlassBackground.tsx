import React from 'react'
import { View, StyleSheet, useWindowDimensions } from 'react-native'
import Svg, { Defs, RadialGradient, LinearGradient, Stop, Rect, Ellipse, Circle } from 'react-native-svg'
import { colors } from '../theme'

/** Soft aurora background from the reference mockups: near-black base,
 *  diffuse green glow top-left, subtle violet ambient right/bottom, faint sparkles. */
export default function GlassBackground({ children }: { children: React.ReactNode }) {
  const { width: w, height: h } = useWindowDimensions()

  return (
    <View style={styles.root}>
      <Svg width={w} height={h} style={StyleSheet.absoluteFill}>
        <Defs>
          <LinearGradient id="base" x1="0" y1="0" x2="1" y2="1">
            <Stop offset="0" stopColor="#0A120E" />
            <Stop offset="0.45" stopColor="#080B10" />
            <Stop offset="1" stopColor="#0A0A12" />
          </LinearGradient>
          <RadialGradient id="greenBig" cx="0.5" cy="0.5" r="0.5">
            <Stop offset="0" stopColor={colors.glowGreen} stopOpacity="0.30" />
            <Stop offset="0.55" stopColor={colors.glowGreen} stopOpacity="0.10" />
            <Stop offset="1" stopColor={colors.glowGreen} stopOpacity="0" />
          </RadialGradient>
          <RadialGradient id="greenSoft" cx="0.5" cy="0.5" r="0.5">
            <Stop offset="0" stopColor={colors.glowGreenSoft} stopOpacity="0.10" />
            <Stop offset="1" stopColor={colors.glowGreenSoft} stopOpacity="0" />
          </RadialGradient>
          <RadialGradient id="violetTop" cx="0.5" cy="0.5" r="0.5">
            <Stop offset="0" stopColor={colors.glowViolet} stopOpacity="0.14" />
            <Stop offset="1" stopColor={colors.glowViolet} stopOpacity="0" />
          </RadialGradient>
          <RadialGradient id="violetBottom" cx="0.5" cy="0.5" r="0.5">
            <Stop offset="0" stopColor={colors.glowViolet} stopOpacity="0.20" />
            <Stop offset="0.6" stopColor={colors.glowViolet} stopOpacity="0.07" />
            <Stop offset="1" stopColor={colors.glowViolet} stopOpacity="0" />
          </RadialGradient>
        </Defs>

        <Rect x="0" y="0" width={w} height={h} fill="url(#base)" />
        <Ellipse cx={w * 0.12} cy={h * 0.1} rx={w * 0.85} ry={h * 0.38} fill="url(#greenBig)" />
        <Ellipse cx={w * 0.75} cy={h * 0.38} rx={w * 0.5} ry={h * 0.2} fill="url(#greenSoft)" />
        <Ellipse cx={w * 0.95} cy={h * 0.06} rx={w * 0.55} ry={h * 0.2} fill="url(#violetTop)" />
        <Ellipse cx={w * 0.92} cy={h * 0.95} rx={w * 0.7} ry={h * 0.3} fill="url(#violetBottom)" />

        <Circle cx={w * 0.08} cy={h * 0.32} r={2.5} fill={colors.greenLight} opacity={0.25} />
        <Circle cx={w * 0.85} cy={h * 0.2} r={2} fill="#DAD4FF" opacity={0.2} />
        <Circle cx={w * 0.2} cy={h * 0.72} r={2} fill={colors.greenLight} opacity={0.16} />
        <Circle cx={w * 0.9} cy={h * 0.6} r={2.5} fill="#DAD4FF" opacity={0.14} />
      </Svg>
      <View style={styles.content}>{children}</View>
    </View>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bgMain },
  content: { flex: 1 },
})
