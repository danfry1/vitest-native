import { defineConfig } from "vitest/config";
import { reactNative } from "vitest-native";

export default defineConfig({
  plugins: [reactNative({ hotRuntime: { allowUnboundedMemory: true } })],
  test: {
    include: ["*.test.ts"],
    globals: true,
    maxWorkers: 1,
    fileParallelism: false,
  },
});
