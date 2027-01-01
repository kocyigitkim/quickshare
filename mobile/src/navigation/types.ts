export type RootStackParamList = {
  Splash: undefined
  Main: undefined
  PairingConfirm: { peerId: string }
  Transfer: { peerId: string }
  Summary: { peerId: string }
  Qr: { initialTab?: 'show' | 'scan' } | undefined
}
