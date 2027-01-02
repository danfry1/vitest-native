/** An automock that failed at an export that throws when the test imported it. */
import { expect, it, vi } from "vitest";

vi.mock("vn-settle-broken/getter.js");

it("fails by name in a package that reads it later, with the error", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await expect(import("vn-settle-broken/getter.js")).rejects.toThrow("brokenGetter");
  await expect(import("vn-settle-consumer/broken-getter.js")).rejects.toMatchObject({
    code: "MOCK_NOT_SEEN_BY_NODE",
    message: expect.stringContaining("brokenGetter"),
  });
});
