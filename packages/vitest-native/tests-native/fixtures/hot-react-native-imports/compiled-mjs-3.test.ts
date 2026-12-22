// One of three identical files on one worker: a compiled .mjs library's imports of React
// Native are the running file's modules, without running all of React Native each time.
import Module, { createRequire } from "node:module";
import { deepModule, root } from "mjs-rn-lib";

type Registry = { ran(): string[] };
const registry = () =>
  Object.values((Module as unknown as { _cache: Record<string, NodeModule> })._cache)
    .map((entry) => (entry?.exports as { __vitestNativeRegistry?: Registry })?.__vitestNativeRegistry)
    .find((found) => found !== undefined)!;
const files = process as { __vnMjsFiles?: number };

test("its imports are this file's modules", () => {
  // Node reads every export of React Native's index the first time a worker loads it.
  files.__vnMjsFiles = (files.__vnMjsFiles ?? 0) + 1;
  if (files.__vnMjsFiles > 1) expect(registry().ran().length).toBeLessThanOrEqual(60);
  const required = createRequire(import.meta.url)("react-native").DeviceEventEmitter;
  expect(root === required).toBe(true);
  const { default: value } = deepModule as { default: { default?: unknown } };
  expect((value.default ?? value) === required).toBe(true);
});
