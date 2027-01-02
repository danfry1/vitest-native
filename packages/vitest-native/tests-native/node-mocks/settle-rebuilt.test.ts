/**
 * A mock registered again while its first factory runs: what the first one started, here
 * ./settle-gated, which needs the waiting package, is not the second one's.
 */
import { expect, it, vi } from "vitest";
import { gate } from "./settle-gate";

const slow = vi.hoisted(() => ({ ...Promise.withResolvers<void>(), asked: false }));
vi.mock("dispatch-redirect-lib", async () => {
  slow.asked = true;
  await slow.promise;
  return { source: "slow" };
});
vi.mock("dispatch-target-lib", async () => {
  await import("./settle-gated");
  return { source: "first" };
});

it("ends both loads", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const loads = Promise.allSettled([import("dispatch-target-lib"), import("vn-settle-consumer")]);
  await vi.waitUntil(() => slow.asked); // The package now waits for the slow mock.
  gate.resolve();
  await vi.waitUntil(() => gate.passed);
  vi.doMock("dispatch-target-lib", async () => {
    await import("./settle-gated");
    return { source: "second" };
  });
  await import("./settle-loop-a");
  slow.resolve();
  for (const load of await loads) expect(load.status).toBe("rejected");
});
