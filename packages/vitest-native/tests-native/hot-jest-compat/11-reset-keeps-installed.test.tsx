import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterAll, expect, test, vi } from "vitest";
import { expectCleanExcept, polluteEverything } from "./surfaces";

// `jest.resetModules()` renews project modules only: an installed package stays loaded
// and is not read again (isResettable in jest-compat/node-registry.mjs, documented in
// website/guide/jest-compat.md). The hot runtime's per-file memo of installed files
// (native/file-facts.mjs, #935) relies on this: it is cleared at each test file, not at a
// reset, because a reset never loads an installed file again. A change to isResettable
// that renews installed packages must clear that memo at the reset too.
const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "vn-reset-installed-"));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
const write = (rel: string, source: string) => {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, source);
  return file;
};

test("every surface is clean", () => {
  expectCleanExcept([]);
});

test("jest.resetModules() keeps an installed package loaded and does not read it again", () => {
  write("node_modules/vn-kept-pkg/package.json", '{"name":"vn-kept-pkg"}');
  const file = write("node_modules/vn-kept-pkg/index.js", "module.exports = { loads: 0 };\n");
  const req = createRequire(write("app/index.js", ""));
  const first = req("vn-kept-pkg") as { loads: number };
  const read = vi.spyOn(fs, "readFileSync");
  let again: unknown;
  let reads: number;
  try {
    jest.resetModules();
    again = req("vn-kept-pkg");
    reads = read.mock.calls.filter(([f]) => String(f) === file).length;
  } finally {
    read.mockRestore();
  }
  expect(again, "the same instance").toBe(first);
  expect(reads, "not read again").toBe(0);
});

test("pollutes every jest-compat surface and does not clean up", async () => {
  await polluteEverything([]);
});
