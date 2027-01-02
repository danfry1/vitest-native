/** An automock that fails at an export that throws: the exports before it are not the mock. */
import { expect, it, vi } from "vitest";

vi.mock("vn-settle-broken/getter.js");

it("fails by name in a package that reads it, with the error", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await expect(import("vn-settle-consumer/broken-getter.js")).rejects.toMatchObject({
    code: "MOCK_NOT_SEEN_BY_NODE",
    message: expect.stringContaining("brokenGetter"),
  });
});
