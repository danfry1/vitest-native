/**
 * Mocks that reach each other, and a factory that imports the package waiting for it: each
 * load ends, and nothing waits for itself.
 */
import { expect, it, vi } from "vitest";

vi.mock("vn-settle-pair-a", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  name: "mock a",
}));
vi.mock("vn-settle-pair-b", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  name: "mock b",
}));

it("builds two partial mocks whose packages depend on each other", async () => {
  const [a, b] = await Promise.all([import("vn-settle-pair-a"), import("vn-settle-pair-b")]);
  expect(a.name).toBe("mock a");
  expect(b.name).toBe("mock b");
  expect(a.other()).toBe("mock b");
  expect(b.other()).toBe("mock a");
});

it("gives vi.importActual the original of a mocked package", async () => {
  vi.resetModules();
  const actual = await vi.importActual<{ name: string }>("vn-settle-pair-a");
  expect(actual.name).toBe("real a");
});

it("names a factory that reads the package waiting for it, and does not hang", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.doMock("dispatch-target-lib", async () => {
    const consumer = await import("vn-settle-consumer");
    return { source: `made from ${consumer.seen}` };
  });
  await expect(import("vn-settle-consumer")).rejects.toMatchObject({
    code: "MOCK_NOT_SEEN_BY_NODE",
    message: expect.stringMatching(/vn-settle-consumer.*which loads 'dispatch-target-lib' itself/),
  });
});

it("lets a factory import that package and read it later", async () => {
  vi.resetModules();
  vi.doMock("dispatch-redirect-lib", async () => {
    await import("vn-settle-consumer/through.js");
    return { source: "late" };
  });
  expect((await import("vn-settle-consumer/through.js")).seen).toBe("late");
});
