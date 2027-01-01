/**
 * Mocks that reach each other, and factories that need the package waiting for them: no
 * load waits for itself, however many modules import the package. One that cannot be given
 * its mock fails by name.
 */
import { beforeEach, expect, it, vi } from "vitest";

const unseen = { code: "MOCK_NOT_SEEN_BY_NODE" };

beforeEach(() => {
  vi.resetModules();
  vi.doUnmock("dispatch-target-lib");
  vi.doUnmock("dispatch-redirect-lib");
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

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
  const actual = await vi.importActual<{ name: string }>("vn-settle-pair-a");
  expect(actual.name).toBe("real a");
});

it("fails by name when the factory imports the package that waits for it", async () => {
  vi.doMock("dispatch-target-lib", async () => {
    const consumer = await import("vn-settle-consumer");
    return { source: `made from ${consumer.seen}` };
  });
  await expect(import("vn-settle-consumer")).rejects.toMatchObject(unseen);
});

it.each(["./settle-a", "./settle-b"])(
  "ends when the factory imports %s, one of two importers of that package",
  async (importer) => {
    vi.doMock("dispatch-target-lib", async () => {
      await import(importer === "./settle-a" ? "./settle-a" : "./settle-b");
      return { source: "needs its consumer" };
    });
    const loads = await Promise.allSettled([import("./settle-a"), import("./settle-b")]);
    for (const load of loads) {
      expect(load).toMatchObject({ status: "rejected", reason: unseen });
    }
  },
);

it("ends when two factories each import the package waiting for the other", async () => {
  vi.doMock("dispatch-target-lib", async () => {
    await import("vn-settle-middle");
    return { source: "target" };
  });
  vi.doMock("dispatch-redirect-lib", async () => {
    await import("vn-settle-consumer");
    return { source: "redirect" };
  });
  const loads = await Promise.allSettled([import("vn-settle-consumer"), import("vn-settle-middle")]);
  expect(loads.some((load) => load.status === "rejected")).toBe(true);
  for (const load of loads) {
    if (load.status === "rejected") expect(load.reason).toMatchObject(unseen);
    else expect(["target", "redirect"]).toContain(load.value.seen);
  }
});
