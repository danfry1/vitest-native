/** A factory that imports the package waiting for its mock: the load ends, by name. */
import { expect, it, vi } from "vitest";

const built = vi.hoisted(() => vi.fn());
vi.mock("dispatch-target-lib", async () => {
  built();
  const consumer = await import("vn-settle-consumer");
  return { source: `made from ${consumer.seen}` };
});

it("fails by name", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await expect(import("vn-settle-consumer")).rejects.toMatchObject({
    code: "MOCK_NOT_SEEN_BY_NODE",
  });
  expect(built).toHaveBeenCalledOnce();
});
