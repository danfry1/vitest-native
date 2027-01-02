/** A `__mocks__` file whose first load fails after `vi.resetModules()` and a second load. */
import { expect, it, vi } from "vitest";

const loads = vi.hoisted(() => [] as PromiseWithResolvers<void>[]);
vi.hoisted(() => {
  (globalThis as any).__vnLateLoad = () => {
    const load = Promise.withResolvers<void>();
    loads.push(load);
    return load.promise;
  };
});
vi.mock("vn-settle-broken/late");

it("serves the second load's exports", async () => {
  const first = import("vn-settle-broken/late").catch((error: Error) => error.message);
  await vi.waitUntil(() => loads.length === 1);
  vi.resetModules();
  const second = import("vn-settle-broken/late");
  await vi.waitUntil(() => loads.length === 2);
  loads[1].resolve();
  await second;
  loads[0].reject(new Error("first load"));
  expect(await first).toBe("first load");
  expect((await import("vn-settle-consumer/broken-late.js")).seen).toBe("mock");
});
