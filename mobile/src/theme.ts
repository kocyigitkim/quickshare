// QuickShare Mobile — Liquid Glass design tokens.
// Fixed spec from the reference mockups: near-black aurora background,
// green glass accent, soft violet secondary ambient.

export const colors = {
  bgMain: '#080B10',
  bgDeep: '#0A1210',
  bgBlue: '#0A0C14',

  glowGreen: '#34D399',
  glowGreenSoft: '#86F7A4',
  glowViolet: '#7C6CF0',

  green: '#5CE08A',
  greenBase: '#34D399',
  greenLight: '#A7F3C0',
  greenMuted: 'rgba(74, 222, 128, 0.16)',
  greenEdge: '#A8F8B8',
  greenCenter: '#76ED94',

  violet: '#8F7FF0',
  violetMuted: 'rgba(139, 124, 240, 0.16)',
  violetText: '#B9AEF5',

  textPrimary: '#F4F7F6',
  textSecondary: '#A9B3B6',
  textMuted: '#727C82',
  textGreen: '#7FE99C',

  danger: '#F87171',

  borderNormal: 'rgba(255,255,255,0.14)',
  borderStrong: 'rgba(255,255,255,0.22)',
  borderSelected: 'rgba(92,224,138,0.7)',
  borderGreenSoft: 'rgba(92,224,138,0.35)',

  glassFill: 'rgba(255,255,255,0.05)',
  glassFillStrong: 'rgba(255,255,255,0.07)',
  glassFillSmall: 'rgba(255,255,255,0.045)',
  greenTint: 'rgba(74, 222, 128, 0.10)',
}

export const gradients = {
  primaryButton: ['#A7F3C0', '#4EC97D'],
  greenText: ['#C4F5CF', '#5CD687'],
  orb: ['#8CEBA6', '#3FBA6C'],
}

export const radius = {
  large: 28,
  card: 24,
  small: 17,
  iconHolder: 15,
  pill: 999,
}

export const spacing = {
  xs: 8,
  sm: 12,
  md: 16,
  lg: 20,
  xl: 24,
  xxl: 32,
  screenPadding: 24,
  sectionGap: 26,
}

export const type = {
  pageTitle: { fontSize: 30, fontWeight: '700' as const },
  sectionTitle: { fontSize: 21, fontWeight: '600' as const },
  cardTitle: { fontSize: 18, fontWeight: '600' as const },
  body: { fontSize: 15.5, fontWeight: '500' as const },
  secondary: { fontSize: 13.5, fontWeight: '400' as const },
  caption: { fontSize: 12, fontWeight: '400' as const },
}
