/**
 * Two project files import one package, whose mock's factory imports one of them (here
 * ./settle-b): neither waits for ever. Node caches a failed import, so each case has a file.
 */
import { expect, it, vi } from "vitest";

const built = vi.hoisted(() => vi.fn());
vi.mock("dispatch-target-lib", async () => {
  built();
  await import("./settle-b");
  return { source: "needs its consumer" };
});

it("ends both loads by name", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const loads = await Promise.allSettled([import("./settle-a"), import("./settle-b")]);
  for (const load of loads) {
    expect(load).toMatchObject({ status: "rejected", reason: { code: "MOCK_NOT_SEEN_BY_NODE" } });
  }
  expect(built).toHaveBeenCalledOnce();
});
