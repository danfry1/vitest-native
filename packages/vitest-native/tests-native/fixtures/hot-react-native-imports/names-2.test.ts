// Every name React Native's index has reaches a library's ES import of it, whatever form
// the index declares it in.
import { createRequire } from "node:module";
import { everything } from "esm-rn-lib";
import * as star from "mjs-star-lib";

const reactNative = createRequire(import.meta.url)("react-native");

test("an ES module can import every name", () => {
  // The engine's own marker on the index is not an export of React Native.
  const names = Object.getOwnPropertyNames(reactNative).filter(
    (name) => name !== "__vitestNativeRegistry",
  );
  expect(names.length).toBeGreaterThan(80);
  expect(names.filter((name) => !(name in everything))).toEqual([]);
});

test("export * passes on every name it copies", () => {
  expect(Object.keys(reactNative).filter((name) => !(name in star))).toEqual([]);
  expect(star.unstable_batchedUpdates).toBe(reactNative.unstable_batchedUpdates);
});
