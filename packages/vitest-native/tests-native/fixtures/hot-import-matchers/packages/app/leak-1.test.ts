import { expect, it } from "vitest";

it("has no matcher an earlier file added", () => {
  expect("toBeLeaked" in expect(0)).toBe(false);
  expect.extend({ toBeLeaked: () => ({ pass: true, message: () => "" }) });
  expect("toBeLeaked" in expect(0)).toBe(true);
});
