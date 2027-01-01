const preset = require('@react-native/jest-preset');

module.exports = {
  ...preset,
  transform: {
    ...preset.transform,
    '^.+\\.ttf$': require.resolve('@react-native/jest-preset/jest/assetFileTransformer.js'),
  },
  transformIgnorePatterns: [
    'node_modules/(?!((jest-)?react-native|react-native-.*|uuid|@react-native(-community)?|@react-navigation|@react-native-documents|@react-native-masked-view|@react-native-async-storage|@react-native-community|@react-native-vector-icons)/)',
  ],
};
