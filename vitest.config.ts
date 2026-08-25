import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    // Her test gerçek TCP/UDP portları ve ayrı OS süreçleri kullanır —
    // dosyaları paralel koşturmak port ve CPU çakışması üretir.
    fileParallelism: false,
    sequence: { concurrent: false },
    testTimeout: 180_000,
    hookTimeout: 120_000,
    teardownTimeout: 60_000,
    reporters: ['default'],
    globalSetup: ['tests/harness/globalSetup.ts'],
  },
})
