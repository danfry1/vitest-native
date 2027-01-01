/** Two factories that each import the package waiting for the other's mock. */
import { expect, it, vi } from "vitest";

const built = vi.hoisted(() => vi.fn());
vi.mock("dispatch-target-lib", async () => {
  built("target");
  await import("vn-settle-middle");
  return { source: "target" };
});
vi.mock("dispatch-redirect-lib", async () => {
  built("redirect");
  await import("vn-settle-consumer");
  return { source: "redirect" };
});

it("ends both loads, each with its mock or by name", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const [consumer, middle] = await Promise.allSettled([
    import("vn-settle-consumer"),
    import("vn-settle-middle"),
  ]);
  for (const [load, mock] of [
    [consumer, "target"],
    [middle, "redirect"],
  ] as const) {
    if (load.status === "rejected") {
      expect(load.reason).toMatchObject({ code: "MOCK_NOT_SEEN_BY_NODE" });
    } else expect(load.value.seen).toBe(mock);
  }
  expect(built.mock.calls.flat().sort()).toEqual(["redirect", "target"]);
});
