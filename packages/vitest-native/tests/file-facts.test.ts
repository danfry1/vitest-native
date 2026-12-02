// What a hot test file learned about installed files (src/native/file-facts.mjs, #935):
// kept for the rest of that test file, under node_modules only, and forgotten when the
// hot runtime's ESM generation (its per-file reset) moves.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { bytesOf, statOf } from "../src/native/file-facts.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "vn-file-facts-"));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
const write = (rel: string, source: string) => {
  const target = path.join(root, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, source);
  return target;
};

const holder = globalThis as { __vitest_native_hot_generation?: { counter: Int32Array } };
let counter: Int32Array;
beforeEach(() => {
  counter = new Int32Array(new SharedArrayBuffer(4));
  counter[0] = 1;
  holder.__vitest_native_hot_generation = { counter };
});
afterEach(() => {
  delete holder.__vitest_native_hot_generation;
});
const nextTestFile = () => Atomics.add(counter, 0, 1);

/** Disk calls `ask` makes for `file`. */
function diskCalls(file: string, ask: () => void) {
  const stat = vi.spyOn(fs, "statSync");
  const read = vi.spyOn(fs, "readFileSync");
  try {
    ask();
    const of = (calls: unknown[][]) => calls.filter(([f]) => f === file).length;
    return { stats: of(stat.mock.calls), reads: of(read.mock.calls) };
  } finally {
    stat.mockRestore();
    read.mockRestore();
  }
}

it("asks the disk once per test file for an installed file", () => {
  const file = write("node_modules/pkg/index.js", "a");
  expect(
    diskCalls(file, () => {
      for (let i = 0; i < 3; i++) {
        expect(statOf(file)?.isFile()).toBe(true);
        expect(bytesOf(file).toString()).toBe("a");
      }
    }),
  ).toEqual({ stats: 1, reads: 1 });
  nextTestFile();
  expect(diskCalls(file, () => (statOf(file), bytesOf(file)))).toEqual({ stats: 1, reads: 1 });
});

it("sees an installed file changed or deleted before the next test file", () => {
  const file = write("node_modules/pkg/changed.js", "a");
  const before = statOf(file)!;
  expect(bytesOf(file).toString()).toBe("a");
  fs.writeFileSync(file, "bb");
  nextTestFile();
  expect(statOf(file)!.size).not.toBe(before.size);
  expect(bytesOf(file).toString()).toBe("bb");
  fs.rmSync(file);
  nextTestFile();
  expect(statOf(file)).toBeUndefined();
  expect(() => bytesOf(file)).toThrow(/ENOENT/);
});

it("asks again for a file it did not find", () => {
  const file = path.join(root, "node_modules/pkg/later.js");
  expect(statOf(file)).toBeUndefined();
  write("node_modules/pkg/later.js", "a");
  expect(statOf(file)?.isFile()).toBe(true);
});

it("asks the disk every time for a file outside node_modules", () => {
  // A test may rewrite its own fixture and load it again in the same file.
  const file = write("app/fixture.js", "a");
  expect(statOf(file)!.size).toBe(1);
  expect(bytesOf(file).toString()).toBe("a");
  fs.writeFileSync(file, "bb");
  expect(statOf(file)!.size).toBe(2);
  expect(bytesOf(file).toString()).toBe("bb");
});

it("asks the disk every time without the hot runtime's generation", () => {
  delete holder.__vitest_native_hot_generation;
  const file = write("node_modules/pkg/cold.js", "a");
  expect(diskCalls(file, () => (statOf(file), statOf(file), bytesOf(file), bytesOf(file)))).toEqual(
    { stats: 2, reads: 2 },
  );
});
