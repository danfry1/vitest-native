import { defineConfig } from "vitest/config";
import { reactNative } from "vitest-native";

export default defineConfig({
  plugins: [reactNative({ hotRuntime: false })],
  // The Jest project's moduleNameMapper `^(\.{1,2}/.*)\.js$` → `$1`, migrated.
  resolve: { alias: [{ find: /^(\.{1,2}\/.*)\.js$/, replacement: "$1" }] },
  test: { include: ["*.test.ts"], testTimeout: 10_000, hookTimeout: 10_000 },
});
