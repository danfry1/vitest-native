/**
 * A cache file a crash cut short is replaced, not trusted and not left in place. The
 * registry's own case is in registry-process.test.ts, the transform cache's in
 * transform-cache.test.ts.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { writeFileAtomically } from "../src/atomic-write.mjs";
import { projectContext, writeProjectContext } from "../src/context.mjs";
// @ts-expect-error — runtime .mjs, no types
import { buildLibraryRegistry } from "../src/native/registry.mjs";

const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "vn-damaged-"));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
afterEach(() => vi.restoreAllMocks());
const dirFor = (name: string) => {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};

describe("writeFileAtomically", () => {
  it("leaves the old file and no temporary one when the write fails", () => {
    const dir = dirFor("failed-write");
    const file = path.join(dir, "entry.json");
    writeFileAtomically(file, "old");
    vi.spyOn(fs, "renameSync").mockImplementation(() => {
      throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
    });
    expect(() => writeFileAtomically(file, "new")).toThrow("ENOSPC");
    expect(fs.readFileSync(file, "utf8")).toBe("old");
    expect(fs.readdirSync(dir)).toEqual(["entry.json"]);
  });

  it("never gives two writes the same temporary name", () => {
    const names: unknown[] = [];
    const rename = fs.renameSync;
    vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      names.push(from);
      rename(from, to);
    });
    const file = path.join(dirFor("names"), "entry.json");
    for (let i = 0; i < 20; i++) writeFileAtomically(file, "same");
    expect(new Set(names).size).toBe(20);
  });
});

it("writes the project context again when its file is damaged", () => {
  // The name is the contents' hash, so every later run of the project reuses this file.
  const fields = { platform: "ios" as const, diagnostics: false, projectRoot: root };
  const cache = dirFor("context");
  const ref = writeProjectContext(fields, cache);
  const file = ref.slice(0, ref.lastIndexOf("#"));
  for (const damaged of ["", fs.readFileSync(file, "utf8").slice(0, 20)]) {
    fs.writeFileSync(file, damaged);
    expect(writeProjectContext(fields, cache)).toBe(ref);
  }
  expect(projectContext(ref)?.projectRoot).toBe(root);
});

it("writes the Expo native module scan again when its file is damaged", async () => {
  const project = dirFor("expo");
  const cache = path.join(project, "cache");
  const pkg = path.join(project, "node_modules", "expo-image");
  fs.mkdirSync(path.join(pkg, "build"), { recursive: true });
  fs.writeFileSync(path.join(project, "package.json"), "{}");
  fs.writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ version: "1.0.0" }));
  fs.writeFileSync(path.join(pkg, "expo-module.config.json"), "{}");
  fs.writeFileSync(
    path.join(pkg, "build", "index.js"),
    "requireOptionalNativeModule('ExpoObserve');",
  );
  // A fresh module each time, as each worker has: the answer is held in memory after that.
  const scan = async () => {
    vi.resetModules();
    // @ts-expect-error — runtime .mjs, no types
    const { expoAbsentModules } = await import("../src/native/expo-module-mocks.mjs");
    return [...expoAbsentModules(project, cache)];
  };
  expect(await scan()).toEqual(["ExpoObserve"]);
  const file = path.join(cache, fs.readdirSync(cache)[0]);
  const whole = fs.readFileSync(file, "utf8");
  fs.writeFileSync(file, "");
  expect(await scan()).toEqual(["ExpoObserve"]);
  expect(fs.readFileSync(file, "utf8")).toBe(whole);
});

it("ignores a damaged record of a failed library registry build", () => {
  const registryFile = path.join(dirFor("failure"), "lib-ios-key.cjs");
  fs.writeFileSync(`${registryFile}.failed.json`, "");
  const build = () =>
    buildLibraryRegistry({
      projectRoot: dirFor("failure"),
      libraryEntries: ["some-library"],
      location: { key: "key", registryFile },
      cacheOnly: true,
    });
  expect(build).not.toThrow();
  expect(build()).toBeNull();
});
