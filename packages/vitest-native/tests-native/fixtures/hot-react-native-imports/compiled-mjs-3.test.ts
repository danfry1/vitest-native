// One of three identical files on one worker: a compiled .mjs library's imports of React
// Native are the running file's modules.
import { createRequire } from "node:module";
import * as dynamic from "mjs-dynamic-lib";
import { deepModule, linking, root } from "mjs-rn-lib";

const reactNative = createRequire(import.meta.url)("react-native");
const required = reactNative.DeviceEventEmitter;

test("its imports are this file's modules", () => {
  expect(root === required).toBe(true);
  const { default: value } = deepModule as { default: { default?: unknown } };
  expect((value.default ?? value) === required).toBe(true);
});

test("a spy on this file's React Native reaches it", () => {
  const spy = vi.spyOn(reactNative, "Linking", "get").mockReturnValue("spied");
  expect(linking()).toBe("spied");
  spy.mockRestore();
  expect(linking()).toBe(reactNative.Linking);
});

test("an import() in a library gets this file's named exports", async () => {
  expect(dynamic.root === required).toBe(true);
  expect((await dynamic.load()).DeviceEventEmitter === required).toBe(true);
});
