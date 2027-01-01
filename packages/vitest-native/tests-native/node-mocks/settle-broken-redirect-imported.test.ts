/** A `__mocks__` file that threw when the test imported it. */
import { expect, it, vi } from "vitest";

vi.mock("vn-settle-broken");

it("fails by name in a package that reads it later, with the error", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await expect(import("vn-settle-broken")).rejects.toThrow("broken mock file");
  await expect(import("vn-settle-consumer/broken.js")).rejects.toMatchObject({
    code: "MOCK_NOT_SEEN_BY_NODE",
    message: expect.stringContaining("broken mock file"),
  });
});
