/**
 * A factory that imports another mock while that one's factory waits for the first's
 * consumer: the last link of the cycle is between two mocks that are being built.
 */
import { expect, it, vi } from "vitest";

const reached = vi.hoisted(() => Promise.withResolvers<void>());
vi.mock("dispatch-target-lib", async () => {
  await reached.promise;
  const redirect = await import("dispatch-redirect-lib");
  return { source: `target of ${redirect.source}` };
});
vi.mock("dispatch-redirect-lib", async () => {
  const consumer = import("vn-settle-consumer");
  setTimeout(reached.resolve, 50);
  return { source: `redirect of ${(await consumer).seen}` };
});

it("ends both loads by name", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const loads = await Promise.allSettled([
    import("vn-settle-consumer"),
    import("vn-settle-middle"),
  ]);
  for (const load of loads) {
    expect(load).toMatchObject({ status: "rejected", reason: { code: "MOCK_NOT_SEEN_BY_NODE" } });
  }
});
