export default {
  getDeviceName: async (): Promise<string> => process.env.QS_DEVICE_NAME ?? 'TestPhone',
  getModel: (): string => process.env.QS_DEVICE_MODEL ?? 'TestModel',
}
