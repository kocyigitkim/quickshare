// RN çekirdeğinden sadece test yolunda kullanılanlar.
export const Platform = {
  OS: (process.env.QS_FAKE_PLATFORM as 'ios' | 'android') ?? 'ios',
  Version: process.env.QS_FAKE_OS_VERSION ?? '18.0',
  select: <T,>(spec: { ios?: T; android?: T; default?: T }): T | undefined =>
    (Platform.OS === 'ios' ? spec.ios : spec.android) ?? spec.default,
}
export default { Platform }
