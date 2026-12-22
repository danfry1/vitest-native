import "cjs-matchers";
import "cjs-requires-esm-matchers";
import "esm-matchers";
import "untyped-esm-matchers";
import { expect, it } from "vitest";

it.each([
  "toBeFromCjs",
  "toBeFromEsm",
  "toBeFromRequiredEsm",
  "toBeFromSetupRequiredEsm",
  "toBeFromUntypedEsm",
])("has %s, which a library adds when it is imported", (matcher) => {
  expect(matcher in expect(0)).toBe(true);
  expect(matcher in expect).toBe(true);
});
