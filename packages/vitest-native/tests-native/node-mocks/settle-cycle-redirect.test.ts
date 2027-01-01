/** A `__mocks__` file whose imports reach the package waiting for it. */
import { expect, it, vi } from "vitest";

vi.mock("vn-settle-pair-b");

it("ends, and the package gets the mock when it reads it later", async () => {
  const a = await import("vn-settle-pair-a");
  const b = await import("vn-settle-pair-b");
  expect(a.name).toBe("real a");
  expect(b).toMatchObject({ source: "__mocks__", seenByMock: "real a" });
});
