/** A `__mocks__` file the test imports itself, whose imports depend on the mocked package. */
import { expect, it, vi } from "vitest";

vi.mock("vn-settle-pair-b");

it("loads", async () => {
  expect(await import("vn-settle-pair-b")).toMatchObject({
    source: "__mocks__",
    seenByMock: "real a",
  });
});
