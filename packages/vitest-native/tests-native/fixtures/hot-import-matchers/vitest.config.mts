import { defineConfig } from "vitest/config";
import { reactNative } from "vitest-native";

export default defineConfig({
  plugins: [reactNative({ hotRuntime: { allowUnboundedMemory: true, esmGeneration: true } })],
  test: {
    include: ["packages/app/*.test.{ts,tsx}"],
    exclude: [],
    globals: true,
    setupFiles: ["./setup.ts"],
    maxWorkers: 1,
    fileParallelism: false,
  },
});
