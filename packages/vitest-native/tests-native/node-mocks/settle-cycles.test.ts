/** Mocks whose packages depend on each other, and modules that only might need the package. */
import { expect, it, vi } from "vitest";

vi.mock("vn-settle-pair-a", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  name: "mock a",
}));
vi.mock("vn-settle-pair-b", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  name: "mock b",
}));
vi.mock("dispatch-target-lib", async (importOriginal) => {
  const { value } = await import("./settle-later");
  return { ...(await importOriginal<object>()), source: value };
});

it("builds two partial mocks whose packages depend on each other", async () => {
  const [a, b] = await Promise.all([import("vn-settle-pair-a"), import("vn-settle-pair-b")]);
  expect(a.name).toBe("mock a");
  expect(b.name).toBe("mock b");
  expect(a.other()).toBe("mock b");
  expect(b.other()).toBe("mock a");
});

it("gives vi.importActual the original of a mocked package", async () => {
  const actual = await vi.importActual<{ name: string }>("vn-settle-pair-a");
  expect(actual.name).toBe("real a");
});

it("does not take a module that imports the package later for one that waits", async () => {
  const { load } = await import("./settle-later");
  expect((await load()).seen).toBe("from the helper");
});
