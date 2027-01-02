/**
 * vi.importActual gets the original when it is the first load of a mocked package, whatever
 * kind of mock it is. Each package here is mocked and not imported before its test.
 */
import { expect, it, vi } from "vitest";

vi.mock("vn-cjs-lib", () => ({ source: "mock" }));
vi.mock("dispatch-redirect-lib", async () => ({ source: "mock" }));
vi.mock("dispatch-target-lib", { spy: true });
vi.mock("dispatch-split-lib");

it.each(["vn-cjs-lib", "dispatch-redirect-lib", "dispatch-target-lib", "dispatch-split-lib"])(
  "loads the original of %s",
  async (name) => {
    const actual = await vi.importActual<Record<string, unknown>>(name);
    expect(Object.values(actual)).not.toContain("mock");
    expect(Object.values(actual).some((value) => vi.isMockFunction(value))).toBe(false);
  },
);

it("still serves the mock", async () => {
  expect((await import("vn-cjs-lib")).source).toBe("mock");
  expect((await import("dispatch-redirect-lib")).source).toBe("mock");
});
