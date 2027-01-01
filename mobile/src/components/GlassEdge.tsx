import React, { useState } from 'react'
import { View, StyleSheet } from 'react-native'
import Svg, { Defs, LinearGradient, RadialGradient, Stop, Rect, Circle } from 'react-native-svg'

let uid = 0

/** Liquid-glass edge lighting: a specular gradient rim (bright at the top,
 *  fading out) plus small glowing glints on the corners, like the reference mockups. */
export default function GlassEdge({
  r,
  sheen = true,
  glints = ['tl'],
  intensity = 1,
}: {
  r: number
  sheen?: boolean
  glints?: ('tl' | 'tr' | 'bl' | 'br')[]
  intensity?: number
}) {
  const [size, setSize] = useState<{ w: number; h: number } | null>(null)
  const [ids] = useState(() => ({ edge: `edge${++uid}`, glint: `glint${uid}` }))

  const w = size?.w ?? 0
  const h = size?.h ?? 0
  const rx = Math.min(r, (h - 1.5) / 2, (w - 1.5) / 2)
  const c = rx - rx / Math.SQRT2 + 0.75

  const glintPos: Record<string, { x: number; y: number }> = {
    tl: { x: c, y: c },
    tr: { x: w - c, y: c },
    bl: { x: c, y: h - c },
    br: { x: w - c, y: h - c },
  }

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill} onLayout={(e) => setSize({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}>
      {size && w > 4 && h > 4 && (
        <Svg width={w} height={h}>
          <Defs>
            <LinearGradient id={ids.edge} x1="0.15" y1="0" x2="0.5" y2="1">
              <Stop offset="0" stopColor="#FFFFFF" stopOpacity={0.65 * intensity} />
              <Stop offset="0.3" stopColor="#FFFFFF" stopOpacity={0.14 * intensity} />
              <Stop offset="1" stopColor="#FFFFFF" stopOpacity={0.03 * intensity} />
            </LinearGradient>
            <RadialGradient id={ids.glint} cx="0.5" cy="0.5" r="0.5">
              <Stop offset="0" stopColor="#FFFFFF" stopOpacity={0.95 * intensity} />
              <Stop offset="0.4" stopColor="#FFFFFF" stopOpacity={0.45 * intensity} />
              <Stop offset="1" stopColor="#FFFFFF" stopOpacity="0" />
            </RadialGradient>
          </Defs>
          {sheen && <Rect x={0.75} y={0.75} width={w - 1.5} height={h - 1.5} rx={rx} stroke={`url(#${ids.edge})`} strokeWidth={1.5} fill="none" />}
          {glints.map((g) => (
            <React.Fragment key={g}>
              <Circle cx={glintPos[g].x} cy={glintPos[g].y} r={7} fill={`url(#${ids.glint})`} />
              <Circle cx={glintPos[g].x} cy={glintPos[g].y} r={1.6} fill="#FFFFFF" opacity={0.95 * intensity} />
            </React.Fragment>
          ))}
        </Svg>
      )}
    </View>
  )
}
