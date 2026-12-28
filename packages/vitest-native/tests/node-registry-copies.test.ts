/**
 * A root `__mocks__` mock of a package reaches every installed copy of it (#898): Jest
 * matches a root mock by name, whichever copy a request resolves to. The registry keys
 * the mock by the file the project root resolves, so another copy is matched by the file
 * that copy gives the same subpath, by `import` or by `require`
 * (`copyEntryOf` in jest-compat/node-registry.mjs). A jest.mock factory stays keyed by
 * the file it resolves to, as Jest keys an explicit mock.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { MANUAL_MOCK_FACTORY, nodeRegistry } from "../src/jest-compat/node-registry.mjs";

const registryUrl = new URL("../src/jest-compat/node-registry.mjs", import.meta.url).href;
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vn-copies-")));
const write = (rel: string, text = "module.exports = {};") => {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
};
const manifest = (rel: string, name: string, exports: unknown) =>
  write(`${rel}/package.json`, JSON.stringify({ name, exports }));
const importOnly = { "./cid": { import: "./lib/cid.js" } };
const dual = { "./cid": { import: "./esm/cid.js", require: "./cjs/cid.cjs" } };

write("package.json", '{ "name": "app" }');
const appFile = write("src/app.js");

// esm-lib: import-only at the root, dual in consumer-a's nested copy.
manifest("node_modules/esm-lib", "esm-lib", importOnly);
const esmRoot = write("node_modules/esm-lib/lib/cid.js");
manifest("node_modules/consumer-a/node_modules/esm-lib", "esm-lib", dual);
const esmNestedImport = write("node_modules/consumer-a/node_modules/esm-lib/esm/cid.js");
const esmNestedRequire = write("node_modules/consumer-a/node_modules/esm-lib/cjs/cid.cjs");
write("node_modules/consumer-a/package.json", '{ "name": "consumer-a" }');
const consumerA = write("node_modules/consumer-a/index.js");

// dual-lib: dual at the root, import-only in consumer-b's nested copy.
manifest("node_modules/dual-lib", "dual-lib", dual);
const dualRootImport = write("node_modules/dual-lib/esm/cid.js");
const dualRootRequire = write("node_modules/dual-lib/cjs/cid.cjs");
manifest("node_modules/consumer-b/node_modules/dual-lib", "dual-lib", importOnly);
const dualNested = write("node_modules/consumer-b/node_modules/dual-lib/lib/cid.js");

// A pnpm layout: consumer-c and its esm-lib live in the store, linked by symlinks.
manifest("node_modules/.pnpm/esm-lib@3.0.0/node_modules/esm-lib", "esm-lib", importOnly);
const esmStore = write("node_modules/.pnpm/esm-lib@3.0.0/node_modules/esm-lib/lib/cid.js");
write(
  "node_modules/.pnpm/consumer-c@1.0.0/node_modules/consumer-c/package.json",
  '{ "name": "consumer-c" }',
);
write("node_modules/.pnpm/consumer-c@1.0.0/node_modules/consumer-c/index.js");
const link = (target: string, at: string) => {
  fs.mkdirSync(path.dirname(path.join(root, at)), { recursive: true });
  fs.symlinkSync(path.join(root, target), path.join(root, at), "junction");
};
link(
  "node_modules/.pnpm/esm-lib@3.0.0/node_modules/esm-lib",
  "node_modules/.pnpm/consumer-c@1.0.0/node_modules/esm-lib",
);
link("node_modules/.pnpm/consumer-c@1.0.0/node_modules/consumer-c", "node_modules/consumer-c");

write("node_modules/other/package.json", '{ "name": "other", "main": "index.js" }');
const otherIndex = write("node_modules/other/index.js");

const registry = nodeRegistry();
afterEach(() => registry.clear());
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

/** A root mock, as jestMockTransform registers one (a factory named for a manual mock). */
const rootMock = (spec: string) => {
  const factory = { [MANUAL_MOCK_FACTORY]: () => ({}) }[MANUAL_MOCK_FACTORY];
  return registry.register(appFile, spec, factory);
};
const from = (file: string) => ({ filename: file });

describe("a root mock and other installed copies of its package", () => {
  it("keeps the root copy's own file", () => {
    const entry = rootMock("esm-lib/cid");
    expect(registry.lookup(esmRoot, "esm-lib/cid")).toBe(entry);
  });

  it("reaches a nested dual copy's import target and its require target", () => {
    const entry = rootMock("esm-lib/cid");
    expect(registry.lookup(esmNestedImport, "esm-lib/cid")).toBe(entry);
    expect(registry.lookup(esmNestedRequire, "esm-lib/cid")).toBe(entry);
    // Node's require from the consumer resolves the nested copy's CommonJS file.
    expect(registry.resolveFrom("esm-lib/cid", consumerA)).toBe(esmNestedRequire);
  });

  // The root copy's own import target is a file other than the one `require` keys.
  it("reaches a dual root copy's import target as well as its require target", () => {
    const entry = rootMock("dual-lib/cid");
    expect(registry.lookup(dualRootRequire, "dual-lib/cid")).toBe(entry);
    expect(registry.lookup(dualRootImport, "dual-lib/cid")).toBe(entry);
  });

  it("reaches an import-only nested copy when the root copy is dual", () => {
    const entry = rootMock("dual-lib/cid");
    expect(registry.lookup(dualNested, "dual-lib/cid")).toBe(entry);
  });

  it("reaches a copy linked from a pnpm store, by its real path", () => {
    const entry = rootMock("esm-lib/cid");
    // Node resolves consumer-c's import from its real path, where pnpm links its
    // dependencies beside it.
    const store = fs.realpathSync(path.join(root, "node_modules/consumer-c"));
    const viaLinks = path.join(path.dirname(store), "esm-lib/lib/cid.js");
    expect(fs.realpathSync(viaLinks)).toBe(esmStore);
    expect(registry.lookup(esmStore, "esm-lib/cid")).toBe(entry);
  });

  it("does not reach a file the copy does not give that subpath", () => {
    rootMock("esm-lib/cid");
    expect(registry.lookup(otherIndex, "other")).toBeUndefined();
  });

  // Jest keys an explicit jest.mock by the file it resolves to.
  it("leaves a jest.mock factory to the file it resolves to", () => {
    registry.register(appFile, "esm-lib/cid", () => ({}));
    expect(registry.lookup(esmNestedImport, "esm-lib/cid")).toBeUndefined();
  });

  // The precompiled React Native registry requires its targets by absolute path.
  it("lets a require of a copy's file by absolute path reach the registry", () => {
    rootMock("esm-lib/cid");
    expect(registry.mayIntercept(esmNestedImport, from(esmNestedImport))).toBe(true);
    expect(registry.mayIntercept(esmStore, from(esmStore))).toBe(true);
    expect(registry.mayIntercept(otherIndex, from(otherIndex))).toBe(false);
  });
});

// A workspace or `file:` dependency: consumer-d's nested esm-lib links to a directory
// outside node_modules, so its real path names no installed package (#899).
manifest("vendor/esm-lib", "esm-lib", dual);
const linkedImport = write("vendor/esm-lib/esm/cid.js");
const linkedRequire = write("vendor/esm-lib/cjs/cid.cjs");
write("node_modules/consumer-d/package.json", '{ "name": "consumer-d" }');
link("vendor/esm-lib", "node_modules/consumer-d/node_modules/esm-lib");
// The same, for a linked copy with no `exports`: its subpath is a file under it.
write("vendor/plain-lib/package.json", '{ "name": "plain-lib" }');
const linkedPlain = write("vendor/plain-lib/cid.js");
write("node_modules/plain-lib/package.json", '{ "name": "plain-lib" }');
const plainRoot = write("node_modules/plain-lib/cid.js");
write("node_modules/consumer-e/package.json", '{ "name": "consumer-e" }');
link("vendor/plain-lib", "node_modules/consumer-e/node_modules/plain-lib");

// A pnpm layout with a dual subpath: consumer-f's dual-lib lives in the store, so its
// `require` target is resolved from there (#899).
manifest("node_modules/.pnpm/dual-lib@3.0.0/node_modules/dual-lib", "dual-lib", dual);
const dualStoreImport = write("node_modules/.pnpm/dual-lib@3.0.0/node_modules/dual-lib/esm/cid.js");
const dualStoreRequire = write(
  "node_modules/.pnpm/dual-lib@3.0.0/node_modules/dual-lib/cjs/cid.cjs",
);
write(
  "node_modules/.pnpm/consumer-f@1.0.0/node_modules/consumer-f/package.json",
  '{ "name": "consumer-f" }',
);
const consumerF = write("node_modules/.pnpm/consumer-f@1.0.0/node_modules/consumer-f/index.js");
link(
  "node_modules/.pnpm/dual-lib@3.0.0/node_modules/dual-lib",
  "node_modules/.pnpm/consumer-f@1.0.0/node_modules/dual-lib",
);

/** The mock a load is served, or undefined for the real module (a lookup's marker for it). */
const served = (file: string, request: string) => {
  const entry = registry.lookup(file, request);
  return typeof entry === "object" ? entry : undefined;
};
/** A jest.mock factory written in the test file. */
const factoryMock = (spec: string) => registry.register(appFile, spec, () => ({}));

// Jest keys an explicit mock by the module id the test file's request resolves to, and
// matches a root (`__mocks__`) mock by request name (jest-runtime `requireModule`,
// jest-resolve `getModuleID` and `getMockModule`) (#899).
describe("jest.mock, jest.unmock and root mocks across copies, as Jest decides them", () => {
  it("keys a factory for a dual subpath by its import target and its require target", () => {
    const entry = factoryMock("dual-lib/cid");
    expect(registry.lookup(dualRootRequire, "dual-lib/cid")).toBe(entry);
    expect(registry.lookup(dualRootImport, "dual-lib/cid")).toBe(entry);
    // Another copy is another module id: a factory does not reach it.
    expect(registry.lookup(dualNested, "dual-lib/cid")).toBeUndefined();
  });

  it("keeps the root mock for other copies when a factory replaces it for the test's own", () => {
    const manual = rootMock("esm-lib/cid");
    const explicit = factoryMock("esm-lib/cid");
    expect(registry.lookup(esmRoot, "esm-lib/cid")).toBe(explicit);
    expect(registry.lookup(esmNestedImport, "esm-lib/cid")).toBe(manual);
    expect(registry.lookup(esmNestedRequire, "esm-lib/cid")).toBe(manual);
  });

  it("unmocks only the copy the test file resolves, for a jest.unmock of a root mock", () => {
    const manual = rootMock("dual-lib/cid");
    registry.unregister(appFile, "dual-lib/cid");
    expect(registry.lookup(dualRootRequire, "dual-lib/cid")).toBeUndefined();
    expect(registry.lookup(dualRootImport, "dual-lib/cid")).toBeUndefined();
    expect(registry.lookup(dualNested, "dual-lib/cid")).toBe(manual);
  });

  it("mocks the test's own copy again for a jest.mock after a jest.unmock", () => {
    rootMock("esm-lib/cid");
    registry.unregister(appFile, "esm-lib/cid");
    const explicit = factoryMock("esm-lib/cid");
    expect(registry.lookup(esmRoot, "esm-lib/cid")).toBe(explicit);
  });

  it("keeps a package's own relative request of a root-mocked file real, in every copy", () => {
    const manual = rootMock("esm-lib/cid");
    expect(served(esmRoot, "./cid.js")).toBeUndefined();
    expect(served(esmNestedImport, "./cid.js")).toBeUndefined();
    expect(served(esmNestedRequire, "../cjs/cid.cjs")).toBeUndefined();
    // By name it is the mock, and for the engine's own loads, which give no request.
    expect(registry.lookup(esmNestedImport, "esm-lib/cid")).toBe(manual);
    expect(registry.lookup(esmNestedImport)).toBe(manual);
  });

  // `require(path.join(__dirname, "cid.js"))`, `require(require.resolve("./cid"))` and an
  // import of a `file:` URL (#917).
  it("keeps a request of a root-mocked file by absolute path or file: URL real", () => {
    rootMock("esm-lib/cid");
    for (const file of [esmRoot, esmNestedImport, esmNestedRequire]) {
      expect(served(file, file)).toBeUndefined();
      expect(served(file, pathToFileURL(file).href)).toBeUndefined();
    }
    factoryMock("esm-lib/cid");
    expect(served(esmRoot, esmRoot)).toBeUndefined();
  });

  it("serves a factory written as a path to requests by path, and the root mock by name", () => {
    const manual = rootMock("esm-lib/cid");
    const explicit = factoryMock(esmRoot);
    expect(registry.lookup(esmRoot, esmRoot)).toBe(explicit);
    expect(registry.lookup(esmRoot, "./cid.js")).toBe(explicit);
    expect(registry.lookup(esmRoot, "esm-lib/cid")).toBe(manual);
  });

  it("serves a factory with no root mock to a request of its file by absolute path", () => {
    const entry = factoryMock("other");
    expect(served(otherIndex, otherIndex)).toBe(entry);
  });

  it("keeps a relative request real when a factory replaces a root mock", () => {
    rootMock("esm-lib/cid");
    factoryMock("esm-lib/cid");
    expect(served(esmRoot, "./cid.js")).toBeUndefined();
  });

  it("serves a factory with no root mock to a relative request of its file", () => {
    const entry = factoryMock("other");
    expect(served(otherIndex, "./index.js")).toBe(entry);
  });

  it("reaches a dual copy in a pnpm store by its require target and its import target", () => {
    const entry = rootMock("dual-lib/cid");
    // Node's require from the consumer's real path resolves the store copy's CommonJS file.
    expect(registry.resolveFrom("dual-lib/cid", consumerF)).toBe(dualStoreRequire);
    expect(registry.lookup(dualStoreRequire, "dual-lib/cid")).toBe(entry);
    expect(registry.lookup(dualStoreImport, "dual-lib/cid")).toBe(entry);
  });

  it("reaches a copy linked from outside node_modules, by its real path", () => {
    const entry = rootMock("esm-lib/cid");
    expect(registry.lookup(linkedImport, "esm-lib/cid")).toBe(entry);
    expect(registry.lookup(linkedRequire, "esm-lib/cid")).toBe(entry);
    expect(registry.mayIntercept(linkedImport, from(linkedImport))).toBe(true);
  });

  it("reaches a linked copy with no exports by the file its subpath names", () => {
    const entry = rootMock("plain-lib/cid");
    expect(registry.lookup(plainRoot, "plain-lib/cid")).toBe(entry);
    expect(registry.lookup(linkedPlain, "plain-lib/cid")).toBe(entry);
  });
});

// `"aliased": "npm:orig-lib@1"` under pnpm: the link carries the alias, and the real path
// the package's own name, so a copy cannot be told by its directory (#917).
manifest("node_modules/.pnpm/orig-lib@1.0.0/node_modules/orig-lib", "orig-lib", dual);
manifest("node_modules/.pnpm/orig-lib@2.0.0/node_modules/orig-lib", "orig-lib", dual);
const store = (version: string, file: string) =>
  write(`node_modules/.pnpm/orig-lib@${version}/node_modules/orig-lib/${file}`);
const aliasRequire = store("1.0.0", "cjs/cid.cjs");
const aliasImport = store("1.0.0", "esm/cid.js");
const aliasOther = store("2.0.0", "cjs/cid.cjs");
link("node_modules/.pnpm/orig-lib@1.0.0/node_modules/orig-lib", "node_modules/aliased");
write(
  "node_modules/.pnpm/consumer-g@1.0.0/node_modules/consumer-g/package.json",
  '{ "name": "consumer-g" }',
);
const consumerG = write("node_modules/.pnpm/consumer-g@1.0.0/node_modules/consumer-g/index.js");
link(
  "node_modules/.pnpm/orig-lib@2.0.0/node_modules/orig-lib",
  "node_modules/.pnpm/consumer-g@1.0.0/node_modules/aliased",
);

describe("a root mock of a package installed under an npm alias by pnpm", () => {
  it("reaches every copy a request by the alias resolves to", () => {
    const entry = rootMock("aliased/cid");
    expect(registry.resolveFrom("aliased/cid", appFile)).toBe(aliasRequire);
    expect(registry.resolveFrom("aliased/cid", consumerG)).toBe(aliasOther);
    for (const file of [aliasRequire, aliasImport, aliasOther]) {
      expect(registry.lookup(file, "aliased/cid")).toBe(entry);
    }
    expect(registry.mayIntercept("aliased/cid", from(consumerG))).toBe(true);
  });

  it("leaves the package's own name and its own paths real", () => {
    rootMock("aliased/cid");
    for (const request of ["orig-lib/cid", "./cid.cjs", aliasRequire]) {
      expect(served(aliasRequire, request)).toBeUndefined();
    }
    expect(served(aliasOther, "orig-lib/cid")).toBeUndefined();
  });

  it("gives the test's own copy to a factory, and other copies the root mock", () => {
    const manual = rootMock("aliased/cid");
    const explicit = factoryMock("aliased/cid");
    expect(registry.lookup(aliasRequire, "aliased/cid")).toBe(explicit);
    expect(registry.lookup(aliasOther, "aliased/cid")).toBe(manual);
    expect(served(aliasRequire, "./cid.cjs")).toBeUndefined();
  });

  it("unmocks only the copy the test file resolves", () => {
    const manual = rootMock("aliased/cid");
    registry.unregister(appFile, "aliased/cid");
    expect(registry.lookup(aliasRequire, "aliased/cid")).toBeUndefined();
    expect(registry.lookup(aliasOther, "aliased/cid")).toBe(manual);
    // Still registered, so a cleared registry has to count it.
    expect(registry.isEmpty()).toBe(false);
    expect(registry.allEntries()).toEqual([manual]);
    registry.clear();
    expect(registry.isEmpty()).toBe(true);
  });
});

// The file an `import` of an import-only subpath loads, as Node chooses it (#900).
describe("the import target a mock is keyed by", () => {
  it("accepts a target with an empty segment, which Node resolves", () => {
    manifest("node_modules/odd-lib", "odd-lib", { "./x": { import: "./lib//x.js" } });
    const file = write("node_modules/odd-lib/lib/x.js");
    const entry = factoryMock("odd-lib/x");
    expect(registry.lookup(file, "odd-lib/x")).toBe(entry);
  });

  it("applies module-sync only where Node does, when require can load an ES module", () => {
    manifest("node_modules/sync-lib", "sync-lib", {
      "./x": { import: { "module-sync": "./sync.js", default: "./default.js" } },
    });
    write("node_modules/sync-lib/sync.js", "export default 1;");
    write("node_modules/sync-lib/default.js", "export default 1;");
    const script = write(
      "keyed.mjs",
      `import path from "node:path";
      import { fileURLToPath } from "node:url";
      import { nodeRegistry } from ${JSON.stringify(registryUrl)};
      const registry = nodeRegistry();
      registry.register(${JSON.stringify(appFile)}, "sync-lib/x", () => ({}));
      const loaded = fileURLToPath(import.meta.resolve("sync-lib/x"));
      console.log(path.basename(loaded), registry.entries.has(loaded));`,
    );
    const run = (...flags: string[]) =>
      execFileSync(process.execPath, [...flags, script], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        env: { ...process.env, NODE_OPTIONS: "" },
      }).trim();
    expect(run("--no-experimental-require-module")).toBe("default.js true");
    if (process.features.require_module) expect(run()).toBe("sync.js true");
  });
});
