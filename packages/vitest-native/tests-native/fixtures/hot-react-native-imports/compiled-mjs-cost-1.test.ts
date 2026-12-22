// One of two identical files: on a hot worker, importing a compiled .mjs library runs the
// React Native modules it uses, not all of React Native.
import Module from "node:module";
import { root } from "mjs-rn-lib";

type Registry = { ran(): string[] };
const hot = "__vitest_native_hot_reset" in globalThis;

test.runIf(hot)("runs few React Native modules", () => {
  expect(root).toBeDefined();
  const registry = Object.values((Module as unknown as { _cache: Record<string, NodeModule> })._cache)
    .map((entry) => (entry?.exports as { __vitestNativeRegistry?: Registry })?.__vitestNativeRegistry)
    .find((found) => found !== undefined)!;
  expect(registry.ran().length).toBeLessThanOrEqual(60);
});
