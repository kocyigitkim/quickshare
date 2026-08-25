// Eş süreç koşucularını (desktop/mobile) tek dosyaya paketler.
// Mobil paket, React Native native modüllerini tests/harness/shims
// altındaki Node karşılıklarıyla değiştirir; mobil ÜRETİM kodu olduğu gibi
// paketlenir (kopyalanmaz, yeniden yazılmaz).

import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '../..')
const out = resolve(root, 'tests/.build')
const shim = (name) => resolve(here, 'shims', name)

const common = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  sourcemap: true,
  logLevel: 'warning',
  // Node yerleşikleri paketlenmez.
  external: ['node:*'],
  banner: { js: "import{createRequire as __cr}from'node:module';const require=__cr(import.meta.url);" },
}

await build({
  ...common,
  entryPoints: [resolve(here, 'desktopRunner.ts')],
  outfile: resolve(out, 'desktopRunner.mjs'),
})

await build({
  ...common,
  entryPoints: [resolve(here, 'mobileRunner.ts')],
  outfile: resolve(out, 'mobileRunner.mjs'),
  define: { __DEV__: 'false' },
  alias: {
    'react-native-tcp-socket': shim('react-native-tcp-socket.ts'),
    'react-native-blob-util': shim('react-native-blob-util.ts'),
    'react-native-quick-base64': shim('react-native-quick-base64.ts'),
    'react-native-udp': shim('react-native-udp.ts'),
    'react-native': shim('react-native.ts'),
    'react-native-device-info': shim('react-native-device-info.ts'),
    '@react-native-async-storage/async-storage': shim('async-storage.ts'),
    uuid: shim('uuid.ts'),
  },
})

console.log('tests/.build hazır: desktopRunner.mjs, mobileRunner.mjs')
