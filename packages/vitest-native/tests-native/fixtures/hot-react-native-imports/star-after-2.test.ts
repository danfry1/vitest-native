// A library's `export *` of React Native has its names, imported after a library that only
// requires React Native.
import { createRequire } from "node:module";
import { root } from "mjs-rn-lib";
import * as star from "mjs-star-lib";

test("export * passes on this file's React Native", () => {
  const required = createRequire(import.meta.url)("react-native").DeviceEventEmitter;
  expect(root === required).toBe(true);
  expect(star.DeviceEventEmitter === required).toBe(true);
});
