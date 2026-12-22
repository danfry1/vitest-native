import { defineConfig } from "vitest/config";
import { reactNative } from "vitest-native";
import { jestCompatSetup, jestMockTransform } from "vitest-native/jest-compat";

export default defineConfig({
  plugins: [
    jestMockTransform(),
    reactNative({
      hotRuntime: { allowUnboundedMemory: true },
      transform: ["mjs-rn-lib", "mjs-dynamic-lib", "mjs-star-lib"],
    }),
  ],
  test: {
    include: ["*.test.ts"],
    globals: true,
    setupFiles: [jestCompatSetup],
    maxWorkers: 1,
    fileParallelism: false,
  },
});
