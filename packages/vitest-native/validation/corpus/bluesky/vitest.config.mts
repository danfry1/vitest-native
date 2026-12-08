import { configDefaults, defineConfig } from 'vitest/config'
import { reactNative } from 'vitest-native'
import { jestCompatAliases, jestCompatSetup, jestMockTransform } from 'vitest-native/jest-compat'
import { fileURLToPath } from 'node:url'
import babel from '@rolldown/plugin-babel'

export default defineConfig({
  plugins: [reactNative({ ...(process.env.VN_HOT === "auto" ? { hotRuntime: "auto" as const } : {}), ...(process.env.VN_OWNERSHIP === "resolution" ? { experimental: { ownershipModel: "resolution" } } : {}), diagnostics: process.env.VN_DIAGNOSTICS === "1",  transform: ["react-native-progress"], presets: { navigation: false } }), babel({ plugins: ["@lingui/babel-plugin-lingui-macro"] }), jestMockTransform()],
  resolve: {
    dedupe: ['react', 'react-test-renderer', 'react-is'],
    alias: [
      ...Object.entries(jestCompatAliases()).map(([find, replacement]) => ({ find, replacement })),
      { find: "#", replacement: fileURLToPath(new URL("./src", import.meta.url)) },
      { find: "crypto", replacement: fileURLToPath(new URL("./src/platform/crypto.ts", import.meta.url)) },
      { find: /^await-lock$/, replacement: fileURLToPath(new URL("./node_modules/await-lock/build/AwaitLock.js", import.meta.url)) },
    ],
  },
  test: {
    globals: true,
    environment: 'node',
    testTimeout: 20000,
    include: ["**/__tests__/**/*spec.[jt]s?(x)", "**/__tests__/**/*test.[jt]s?(x)", "**/?(*.)+(spec|test).[jt]s?(x)", "**/__tests__/**/*spec.ios.[jt]s?(x)", "**/__tests__/**/*test.ios.[jt]s?(x)", "**/?(*.)+(spec|test).ios.[jt]s?(x)", "**/__tests__/**/*spec.native.[jt]s?(x)", "**/__tests__/**/*test.native.[jt]s?(x)", "**/?(*.)+(spec|test).native.[jt]s?(x)"],
    clearMocks: false,
    exclude: [...configDefaults.exclude, "**/__rsc_tests__/**", "**/*__tests__/*/**/__mocks__*", "**/*__tests__/*/**/__mocks__*/**", "**/*__e2e__/**", "**/*bskylink/**", "**/*.{mjs,cjs,mts,cts}"],
    setupFiles: [jestCompatSetup, "./jest/jestSetup.js"],
  },
})
