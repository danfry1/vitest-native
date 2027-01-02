/** A factory that failed when it was built early is reported with its own error. */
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
});
