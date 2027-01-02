/** A `__mocks__` file loaded again in jest.isolateModulesAsync: the outer load counts after it. */
import { createRequire } from "node:module";
import { beforeEach, expect, it, vi } from "vitest";

declare const jest: { isolateModulesAsync(run: () => Promise<void>): Promise<void> };
const loads = vi.hoisted(() => [] as (() => Promise<void>)[]);
vi.hoisted(() => {
  (globalThis as any).__vnLateLoad = () => loads.shift()?.();
});
vi.mock("vn-settle-broken/late");

const require = createRequire(import.meta.url);
const works = async () => {};
const fails = async () => {
  throw new Error("broken load");
};

beforeEach(() => {
  vi.resetModules();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

it("serves the outer mock after a load that failed inside", async () => {
  loads.push(works, fails);
  await import("vn-settle-broken/late");
  await jest.isolateModulesAsync(async () => {
    await expect(import("vn-settle-broken/late")).rejects.toThrow("broken load");
  });
  expect(loads).toEqual([]);
  expect(require("vn-settle-broken/late.js").source).toBe("mock");
});

it("reports the outer failure after a load that worked inside", async () => {
  loads.push(fails, works);
  await expect(import("vn-settle-broken/late")).rejects.toThrow("broken load");
  await jest.isolateModulesAsync(async () => {
    await import("vn-settle-broken/late");
  });
  expect(loads).toEqual([]);
  expect(() => require("vn-settle-broken/late.js")).toThrow(/building it failed \(broken load\)/);
});
