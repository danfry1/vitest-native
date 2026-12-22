// Every name React Native's index provides reaches a library's ES import of it, whatever
// form the index declares it in.
import { createRequire } from "node:module";
import { everything } from "esm-rn-lib";
import * as star from "mjs-star-lib";

const reactNative = createRequire(import.meta.url)("react-native");
// Reading a name React Native has removed throws what to use instead.
const isRemoved = (name: string) => {
  try {
    void reactNative[name];
    return false;
  } catch {
    return true;
  }
};
// The engine's own marker on the index is not an export of React Native.
const all = Object.getOwnPropertyNames(reactNative).filter(
  (name) => name !== "__vitestNativeRegistry",
);

test("an ES module can import every name", () => {
  const provided = all.filter((name) => !isRemoved(name));
  expect(provided.length).toBeGreaterThan(80);
  const library = everything as Record<string, unknown>;
  expect(provided.filter((name) => !Object.is(library[name], reactNative[name]))).toEqual([]);
});

test("a removed name is not offered, so it cannot clash with a library's own", () => {
  expect(all.filter((name) => isRemoved(name) && name in everything)).toEqual([]);
});

test("export * passes on every name it copies", () => {
  expect(Object.keys(reactNative).filter((name) => !(name in star))).toEqual([]);
  expect(star.unstable_batchedUpdates).toBe(reactNative.unstable_batchedUpdates);
});
