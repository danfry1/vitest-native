/** A factory that fails is reported with its own error, not as one that has not settled. */
import { expect, it, vi } from "vitest";

vi.mock("dispatch-target-lib", async () => {
  await Promise.resolve();
  throw new Error("no such setting");
});

it("names the factory's error", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const error = await import("vn-settle-consumer").then(
    () => undefined,
    (thrown: Error) => thrown,
  );
  expect(error).toMatchObject({
    code: "MOCK_NOT_SEEN_BY_NODE",
    message: expect.stringMatching(/the vi\.mock of 'dispatch-target-lib' .*no such setting/s),
  });
  expect(error?.message).not.toContain("has not settled");
});
