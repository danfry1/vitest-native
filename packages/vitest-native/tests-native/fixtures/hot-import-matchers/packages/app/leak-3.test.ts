import { expect, it } from "vitest";

it("has no matcher an earlier file added", () => {
  expect("toBeLeaked" in expect(0)).toBe(false);
  expect.extend({ toBeLeaked: () => ({ pass: true, message: () => "" }) });
  expect("toBeLeaked" in expect(0)).toBe(true);
});

it("has no matcher from a CommonJS library only an earlier file imported", async () => {
  expect("toBeFromImportText" in expect(0)).toBe(false);
  await import("cjs-import-text");
  expect("toBeFromImportText" in expect(0)).toBe(true);
});
