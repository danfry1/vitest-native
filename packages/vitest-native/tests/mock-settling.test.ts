/**
 * Which packages an installed one can load by its manifests, which decides the mocks that
 * are built before it loads (src/native/mock-settling.mjs).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, expect, it } from "vitest";
import { factoryMocksIn, packagesReachedFrom } from "../src/native/mock-settling.mjs";

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vn-settling-")));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

function install(at: string, manifest: Record<string, unknown>): string {
  const dir = path.join(root, at);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify(manifest));
  return dir;
}

it("follows dependencies, peers and optional ones, nested copies first, past cycles", () => {
  const app = install("node_modules/app-lib", {
    name: "app-lib",
    dependencies: { middle: "1" },
    peerDependencies: { peer: "1" },
    optionalDependencies: { "not-installed": "1" },
    devDependencies: { "dev-only": "1" },
  });
  install("node_modules/app-lib/node_modules/middle", {
    name: "middle",
    dependencies: { nested: "1", "app-lib": "1" },
  });
  install("node_modules/middle", { name: "middle", dependencies: { hoisted: "1" } });
  install("node_modules/nested", { name: "nested" });
  install("node_modules/peer", { name: "peer" });
  install("node_modules/dev-only", { name: "dev-only" });

  expect([...packagesReachedFrom(app)].sort()).toEqual([
    "app-lib",
    "middle",
    "nested",
    "not-installed",
    "peer",
  ]);
});

it("counts an npm alias under both names, and does not walk React Native or build tools", () => {
  const lib = install("node_modules/@scope/lib", {
    name: "@scope/lib",
    dependencies: { alias: "npm:original@1", "react-native": "1", "@expo/cli": "1" },
  });
  install("node_modules/alias", { name: "original" });
  install("node_modules/react-native", { name: "react-native", dependencies: { metro: "1" } });
  install("node_modules/@expo/cli", { name: "@expo/cli", dependencies: { glob: "1" } });

  expect([...packagesReachedFrom(lib)].sort()).toEqual([
    "@expo/cli",
    "@scope/lib",
    "alias",
    "original",
    "react-native",
  ]);
});

it("tells the mocks written with an async function from the others", () => {
  const code = `
    // vi.mock("commented-out", async () => ({}));
    /* vi.mock("commented-out-too", async () => ({})); */
    const quotes = text.replace(/["'\`]/g, "").replace(/\\/*$/, "");
    const text = 'vi.mock("in-a-string", async () => ({}))';
    vi.mock("arrow", async (importOriginal) => ({ ...(await importOriginal()) }));
    __vi_import_0__.vi.mock('no-parameters', async () => ({}));
    vi.doMock("one-name", async original => original());
    vi.mock("named", /* why */
      // and how
      async function named(load = () => {}) {});
    vi.mock(\`template\`, async () => ({}));
    vi.mock("sync", () => ({ load: async () => {} }));
    vi.mock("returns-a-promise", () => import("./mock"));
    vi.mock("by-name", asyncFactory);
    vi.mock("automock");
    vi.mock("spied", { spy: true });
    vi.mock("both", async () => ({}));
    vi.doMock("both", () => ({}));
  `;
  expect(Object.fromEntries(factoryMocksIn(code))).toEqual({
    arrow: true,
    "no-parameters": true,
    "one-name": true,
    named: true,
    template: true,
    sync: false,
    "returns-a-promise": false,
    "by-name": false,
    both: false,
  });
});

it("scans a long comment inside a call in linear time", () => {
  const banner = `${"/".repeat(5000)}\n${"/* a */".repeat(5000)}`;
  const started = performance.now();
  expect(factoryMocksIn(`vi.doMock(${banner} name, async () => ({}));`).size).toBe(0);
  expect(factoryMocksIn(`vi.doMock(${banner} "x", async () => ({}));`).get("x")).toBe(true);
  expect(performance.now() - started).toBeLessThan(5000);
});

it.each([
  ["after an arrow", "const t = (s) => /`/.test(s);"],
  ["on a line of its own", "const list = [\n    /`/,\n];"],
])("reads a mock after a regular expression %s", (_, before) => {
  const code = `${before}\nvi.doMock("x", async () => ({ a: \`b\` }));`;
  expect(factoryMocksIn(code).get("x")).toBe(true);
});
