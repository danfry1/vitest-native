/** A `__mocks__` file with a syntax error, which Vite cannot serve. */
import { expect, it, vi } from "vitest";

vi.mock("vn-settle-broken/unserved");

it("does not fail a package that only could read it", async () => {
  expect((await import("vn-settle-consumer/unrelated.js")).name).toBe("unrelated");
});

it("fails by name in a package that reads it, with the error", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await expect(import("vn-settle-consumer/broken-unserved.js")).rejects.toMatchObject({
    code: "MOCK_NOT_SEEN_BY_NODE",
    message: expect.stringContaining("Parse failure"),
  });
});
