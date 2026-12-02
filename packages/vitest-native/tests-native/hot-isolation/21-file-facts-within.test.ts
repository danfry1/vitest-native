import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, expect, it, vi } from "vitest";

// Within one test file, an installed file loaded again and again is checked on disk
// once (file-facts.mjs, #935): one stat for the held resolution of a bare request and
// for the compiled output's key, and one read to compare Node's source with the file.
// Every later load in the same file is answered without touching the disk.
const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "vn-file-facts-"));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
const write = (rel: string, source: string) => {
  const target = path.join(root, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, source);
  return target;
};
const req = createRequire(write("app/index.js", ""));

/** stat and read calls `load` makes for `file`. */
function diskCallsFor(file: string, load: () => unknown) {
  const stat = vi.spyOn(fs, "statSync");
  const read = vi.spyOn(fs, "readFileSync");
  try {
    load();
    const of = (calls: unknown[][]) => calls.filter(([f]) => String(f) === file).length;
    return { stats: of(stat.mock.calls), reads: of(read.mock.calls) };
  } finally {
    stat.mockRestore();
    read.mockRestore();
  }
}

it("checks a compiled package's file on disk once however often it loads", () => {
  // Named like the package this suite compiles (`transform` in its config), so the
  // engine compiles it, and loaded by a bare request, so its resolution is held.
  write("node_modules/untranspiled-jsx-lib/package.json", '{"name":"untranspiled-jsx-lib"}');
  const file = write("node_modules/untranspiled-jsx-lib/index.js", 'export const kind = "esm";\n');
  const load = () => {
    delete req.cache[file];
    return (req("untranspiled-jsx-lib") as { kind: string }).kind;
  };
  expect(load()).toBe("esm");
  const calls = diskCallsFor(file, () => {
    for (let i = 0; i < 3; i++) expect(load()).toBe("esm");
  });
  expect(calls, "no memo-hit stat, transform key stat or source read again").toEqual({
    stats: 0,
    reads: 0,
  });
});

it("compares an imported package's source with its file once however often it loads", async () => {
  // A CommonJS file imported by Node in each generation the hot runtime stamps
  // (`vnhot`): the loader compares the source Node read with the file and stats it
  // for the generation's fingerprint. The fingerprint stat happens on every supported
  // Node, so the stat count proves the memo everywhere. The comparison read happens only
  // where Node leaves the CommonJS load to this loader (24.18 and later, 26); on Node 22
  // and earlier 24 releases Node reloads it through its CommonJS loader, no read is made
  // with or without the memo, and the read count proves nothing there.
  write("node_modules/vn-cjs-pkg/package.json", '{"name":"vn-cjs-pkg"}');
  const file = write("node_modules/vn-cjs-pkg/index.js", 'exports.kind = "cjs";\n');
  const nativeImport = req(path.join(import.meta.dirname, "native-import.cjs")) as (
    url: string,
  ) => Promise<{ kind: string }>;
  const url = pathToFileURL(file).href;
  expect((await nativeImport(`${url}?vnhot=1`)).kind).toBe("cjs");
  const stat = vi.spyOn(fs, "statSync");
  const read = vi.spyOn(fs, "readFileSync");
  let stats: number;
  let reads: number;
  try {
    for (let i = 2; i < 5; i++) expect((await nativeImport(`${url}?vnhot=${i}`)).kind).toBe("cjs");
    const of = (calls: unknown[][]) => calls.filter(([f]) => String(f) === file).length;
    stats = of(stat.mock.calls);
    reads = of(read.mock.calls);
  } finally {
    stat.mockRestore();
    read.mockRestore();
  }
  expect({ stats, reads }, "no fingerprint stat or source comparison read again").toEqual({
    stats: 0,
    reads: 0,
  });
});
