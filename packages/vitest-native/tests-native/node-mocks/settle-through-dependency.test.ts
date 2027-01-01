/**
 * The mocked package is a dependency of a dependency, and the mock an automock or a
 * `__mocks__` file, which Vitest builds only when it is imported (#322).
 */
import { expect, it, vi } from "vitest";
import { seen } from "vn-settle-consumer/through.js";
import { fnSeen } from "vn-settle-consumer";

vi.mock("dispatch-redirect-lib");
vi.mock("dispatch-target-lib", { spy: true });

it("serves a __mocks__ file the test did not import", () => {
  expect(seen).toBe("__mocks__");
});

it("serves a spied module the test did not import", () => {
  expect(vi.isMockFunction(fnSeen)).toBe(true);
});
