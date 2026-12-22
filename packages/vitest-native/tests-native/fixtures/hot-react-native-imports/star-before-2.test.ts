// A library's `export *` of React Native has its names, imported before a library that only
// requires React Native.
import { createRequire } from "node:module";
import * as star from "mjs-star-lib";
import { root } from "mjs-rn-lib";

test("export * passes on this file's React Native", () => {
  const required = createRequire(import.meta.url)("react-native").DeviceEventEmitter;
  expect(root === required).toBe(true);
  expect(star.DeviceEventEmitter === required).toBe(true);
});
