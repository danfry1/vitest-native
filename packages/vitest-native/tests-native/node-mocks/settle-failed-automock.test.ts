/** An automock whose original failed to load leaves an empty object, which is not the mock. */
import { expect, it, vi } from "vitest";

vi.mock("vn-settle-middle");
// Not an async function, so the original of vn-settle-middle fails when it requires this.
vi.mock("dispatch-redirect-lib", () => Promise.resolve({ source: "late" }));

it("fails by name in a package that reads it", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await expect(import("vn-settle-middle")).rejects.toMatchObject({
    code: "MOCK_NOT_SEEN_BY_NODE",
  });
  await expect(import("vn-settle-consumer/through.js")).rejects.toMatchObject({
    code: "MOCK_NOT_SEEN_BY_NODE",
    message: expect.stringContaining("building it failed"),
  });
});
