import React from 'react'
import { Text, type TextStyle, type StyleProp } from 'react-native'
import MaskedViewImport from '@react-native-masked-view/masked-view'
import LinearGradient from 'react-native-linear-gradient'
import { gradients } from '../theme'

const MaskedView = MaskedViewImport as any

export default function GradientText({ children, style, colors }: { children: string; style?: StyleProp<TextStyle>; colors?: string[] }) {
  return (
    <MaskedView maskElement={<Text style={style}>{children}</Text>}>
      <LinearGradient colors={colors ?? gradients.greenText} start={{ x: 0, y: 0 }} end={{ x: 0, y: 1 }}>
        <Text style={[style, { opacity: 0 }]}>{children}</Text>
      </LinearGradient>
    </MaskedView>
  )
}
