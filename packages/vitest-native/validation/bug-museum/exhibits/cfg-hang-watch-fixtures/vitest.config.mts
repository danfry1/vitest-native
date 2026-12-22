// The hot runtime, where the hang watch is on by default.
import { defineConfig } from "vitest/config";
import { reactNative } from "vitest-native";

export default defineConfig({
  plugins: [reactNative({ hotRuntime: true })],
  test: {
    include: ["*.test.{ts,tsx}"],
    maxWorkers: 2,
    testTimeout: 10_000,
    hookTimeout: 10_000,
  },
});
