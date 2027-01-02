/**
 * An installed package that reads a mocked dependency while it loads gets the mock, though
 * the factory is async and the test never imports the mocked package itself: the usual
 * `importOriginal` partial mock, as in #322.
 */
import { expect, it, vi } from "vitest";
import { kindSeen, seen } from "vn-settle-consumer";

const runs = vi.hoisted(() => ({ target: 0, undeclared: 0 }));

vi.mock("dispatch-target-lib", async (importOriginal) => {
  runs.target++;
  return { ...(await importOriginal<object>()), source: "partial" };
});
vi.mock("dispatch-split-lib/index.js", async () => {
  runs.undeclared++;
  return { source: "never imported" };
});

it("serves the async factory's mock to the package's load", () => {
  expect(seen).toBe("partial");
  expect(kindSeen).toBe("top");
});

it("serves it to a package Node loads as an ES module", async () => {
  expect((await import("vn-settle-consumer/esm.mjs")).seen).toBe("partial");
});

it("runs the factory once, and gives the test's import the same mock", async () => {
  expect((await import("dispatch-target-lib")).source).toBe("partial");
  expect(runs.target).toBe(1);
});

it("does not run the factory of a mock no imported package depends on", () => {
  expect(runs.undeclared).toBe(0);
});

it("serves it again to a package loaded after vi.resetModules()", async () => {
  vi.resetModules();
  vi.doMock("dispatch-redirect-lib", async () => ({ source: "after the reset" }));
  expect((await import("vn-settle-consumer/through.js")).seen).toBe("after the reset");
});
