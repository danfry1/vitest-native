/**
 * The worker's real path of an installed file (src/native/installed-realpath.mjs, #936) must
 * equal `fs.realpathSync` for every path, value or error code, however the cache was filled
 * before. It works an installed file out from its directory's held real path, so the oracle
 * runs over the layouts where a path and its directory's real path part ways: package
 * managers' symlinked layouts (pnpm's `.pnpm`, bun's isolated `.bun`, workspaces), files
 * that are symlinks (and chains of them), symlinked directories mid-path, dangling links,
 * paths under a file, other case spellings (case-insensitive filesystems), the other
 * drive-letter case (Windows) and spellings that are not normalized. Directory links are junctions on Windows, relative symlinks
 * elsewhere, as package managers make them.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, expect, it } from "vitest";
// @ts-expect-error — runtime .mjs, no types
import { holdForThisWorker, nodeRealpath } from "../src/native/installed-realpath.mjs";

// This file stands for a test worker, whose entry turns holding on.
holdForThisWorker();

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "vn-realpath-oracle-"));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

const windows = process.platform === "win32";

function random(seed: number) {
  // mulberry32: the same layouts on every run and platform.
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function write(file: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "");
  return file;
}
function linkDir(target: string, link: string) {
  fs.mkdirSync(path.dirname(link), { recursive: true });
  if (windows) fs.symlinkSync(target, link, "junction");
  else fs.symlinkSync(path.relative(path.dirname(link), target), link);
  return link;
}
function linkFile(target: string, link: string, relative: boolean) {
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(relative ? path.relative(path.dirname(link), target) : target, link, "file");
  return link;
}

/** Every spelling worth asking about a path: as made, case-swapped segments, drive case. */
function spellings(file: string) {
  const out = [file];
  const parts = file.split(path.sep);
  const swap = (s: string) => (s === s.toUpperCase() ? s.toLowerCase() : s.toUpperCase());
  // The last two segments, then the package-manager segment if there is one.
  for (const i of [parts.length - 1, parts.length - 2]) {
    if (i > 0) out.push(parts.map((p, j) => (j === i ? swap(p) : p)).join(path.sep));
  }
  const store = parts.findIndex((p) => p === ".pnpm" || p === ".bun");
  if (store >= 0) out.push(parts.map((p, j) => (j === store + 1 ? swap(p) : p)).join(path.sep));
  if (/^[A-Za-z]:/.test(file)) out.push(swap(file[0]) + file.slice(1));
  // Spellings that are not normalized: a trailing separator, a `..` detour, `/` on Windows.
  const dir = path.dirname(file);
  out.push(file + path.sep, [dir, "..", path.basename(dir), path.basename(file)].join(path.sep));
  if (windows) out.push(file.replaceAll("\\", "/"));
  return out;
}

/**
 * One generated install: packages laid out plain, the pnpm way, the bun isolated way, as a
 * linked workspace, or scoped; inside each, nested directories, a directory link mid-path,
 * file links (relative and absolute, some chained, some across packages), a dangling link,
 * and a pnpm-style sibling link to a dependency.
 */
/** The shapes the generated layouts made, so a run that stops making one cannot pass. */
const generated = new Set<string>();

function layout(seed: number) {
  const rand = random(seed);
  const pick = <T>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)];
  const root = path.join(scratch, `s${seed}`);
  const app = path.join(root, "app");
  const nm = path.join(app, "node_modules");
  const asked: string[] = [];
  const files: string[] = [];
  const packages = 2 + Math.floor(rand() * 4);
  const entries: string[] = [];
  for (let k = 0; k < packages; k++) {
    const name = (rand() < 0.25 ? "@scope/" : "") + `Pkg${k}`;
    const shape = pick(["plain", "pnpm", "bun", "workspace"] as const);
    generated.add(shape);
    if (name.startsWith("@")) generated.add("scoped");
    const visible = path.join(nm, name);
    const real =
      shape === "plain"
        ? visible
        : shape === "pnpm"
          ? path.join(nm, ".pnpm", `${name.replace("/", "+")}@1.0.${k}`, "node_modules", name)
          : shape === "bun"
            ? path.join(nm, ".bun", `${name.replace("/", "+")}@1.0.${k}`, "node_modules", name)
            : path.join(root, "packages", name);
    // Files, some in nested directories.
    for (let f = 0; f < 2 + Math.floor(rand() * 4); f++) {
      const depth = Math.floor(rand() * 3);
      const dirs = Array.from({ length: depth }, (_, d) => `d${d}${pick(["a", "B"])}`);
      files.push(write(path.join(real, ...dirs, `f${f}.js`)));
    }
    write(path.join(real, "package.json"));
    if (shape !== "plain") linkDir(real, visible);
    entries.push(visible);
    // A directory link mid-path: lib -> dist.
    if (rand() < 0.6) {
      write(path.join(real, "dist", "index.js"));
      linkDir(path.join(real, "dist"), path.join(real, "lib"));
      generated.add("directory link mid-path");
      asked.push(path.join(visible, "lib", "index.js"), path.join(visible, "lib"));
    }
    // A pnpm-style sibling link: <store>/node_modules/dep -> another package's real dir.
    if (k > 0 && (shape === "pnpm" || shape === "bun") && rand() < 0.7) {
      const dep = path.join(path.dirname(real), `Dep${k}`);
      linkDir(path.dirname(files[0]), dep);
      generated.add("sibling dependency link");
      asked.push(dep, path.join(dep, path.basename(files[0])));
    }
  }
  // File links: to a file in another directory, relative or absolute; some chained.
  for (let l = 0; l < 3; l++) {
    const target = pick(files);
    const at = path.join(pick(entries), `link${l}.js`);
    linkFile(target, at, rand() < 0.5);
    generated.add("file link");
    asked.push(at);
    if (rand() < 0.5) {
      const chained = path.join(pick(entries), `chain${l}.js`);
      linkFile(at, chained, rand() < 0.5);
      generated.add("chain of file links");
      asked.push(chained);
    }
  }
  // A dangling link, a missing file, a path under a file, and one under the dangling link.
  const dangling = linkFile(
    path.join(root, "gone.js"),
    path.join(pick(entries), "dangling.js"),
    true,
  );
  asked.push(
    dangling,
    path.join(dangling, "x.js"),
    path.join(pick(entries), "missing.js"),
    path.join(pick(files), "under-a-file.js"),
  );
  // Each file through its visible package path and its real one.
  for (const file of files) {
    asked.push(file);
    for (const entry of entries) {
      const real = fs.realpathSync(entry);
      if (file.startsWith(real + path.sep)) asked.push(path.join(entry, path.relative(real, file)));
    }
  }
  // The node_modules directories themselves.
  asked.push(nm, ...entries.map((entry) => path.dirname(entry)), path.join(nm, ".pnpm"));
  // Directories and package roots too, then every spelling, in a seeded order, each twice.
  asked.push(...asked.map((file) => path.dirname(file)));
  const all = asked.flatMap(spellings);
  for (let i = all.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [all[i], all[j]] = [all[j], all[i]];
  }
  return [...all, ...all.slice().reverse()];
}

const outcome = (realpath: (file: string) => string, file: string) => {
  try {
    return { real: realpath(file) };
  } catch (error) {
    return { code: (error as NodeJS.ErrnoException).code };
  }
};

it("gives fs.realpathSync's answer for every path of every generated install", () => {
  let compared = 0;
  let installed = 0;
  let failures = 0;
  for (let seed = 1; seed <= 20; seed++) {
    // A layout does not change while it is asked about: fs.realpathSync's answer for each
    // distinct path is worked out once (Windows' filesystem calls are slow), while the
    // cache is asked every time, in a seeded order, each path twice.
    const expected = new Map<string, ReturnType<typeof outcome>>();
    for (const file of layout(seed)) {
      let answer = expected.get(file);
      if (answer === undefined) expected.set(file, (answer = outcome(fs.realpathSync, file)));
      expect({ file, ...outcome(nodeRealpath, file) }).toEqual({ file, ...answer });
      compared++;
      if (/[\\/]node_modules[\\/]/.test(file)) installed++;
      if (answer.code) failures++;
    }
  }
  // What it checked, so a generator that stops making layouts or shapes cannot pass quietly.
  expect([...generated].sort()).toEqual([
    "bun",
    "chain of file links",
    "directory link mid-path",
    "file link",
    "plain",
    "pnpm",
    "scoped",
    "sibling dependency link",
    "workspace",
  ]);
  expect(installed).toBeGreaterThan(10_000); // 14,808 on macOS
  expect(failures).toBeGreaterThan(700); // 1,416 on macOS; more where case matters
  expect(compared).toBeGreaterThan(installed);
}, 60_000); // About 1 s here; a Windows runner's filesystem calls are many times slower.

it("resolves `..` after a symlinked directory by name, as fs.realpathSync does", () => {
  // node_modules/link -> ../elsewhere/inner. Both node_modules/a/f.js and elsewhere/a/f.js
  // exist, so node_modules/link/../a/f.js has a wrong answer to give: the link target's
  // parent's a/f.js. fs.realpathSync resolves `..` by name first.
  const root = path.join(scratch, "detour");
  const nm = path.join(root, "app", "node_modules");
  const byName = write(path.join(nm, "a", "f.js"));
  write(path.join(root, "elsewhere", "a", "f.js"));
  fs.mkdirSync(path.join(root, "elsewhere", "inner"), { recursive: true });
  linkDir(path.join(root, "elsewhere", "inner"), path.join(nm, "link"));
  const asked = [nm, "link", "..", "a", "f.js"].join(path.sep);
  for (const file of [path.join(nm, "link"), asked, asked]) {
    expect({ file, ...outcome(nodeRealpath, file) }).toEqual({
      file,
      ...outcome(fs.realpathSync, file),
    });
  }
  expect(nodeRealpath(asked)).toBe(fs.realpathSync(byName));
});

it("gives fs.realpathSync's answer for each named shape, asked in either order", () => {
  const root = path.join(scratch, "named");
  const nm = path.join(root, "app", "node_modules");
  const real = path.join(nm, ".pnpm", "lib@1.0.0", "node_modules", "lib");
  const file = write(path.join(real, "src", "index.js"));
  const other = write(path.join(real, "other", "target.js"));
  linkDir(real, path.join(nm, "lib"));
  // A file that is a link to a file in another directory, and a chain of two.
  const fileLink = linkFile(other, path.join(real, "src", "alias.js"), true);
  const chain = linkFile(fileLink, path.join(real, "src", "chain.js"), false);
  // A dangling link.
  const dangling = linkFile(
    path.join(real, "nowhere.js"),
    path.join(real, "src", "dangling.js"),
    true,
  );
  const shapes = {
    "a file that is a symlink": path.join(nm, "lib", "src", "alias.js"),
    "a chain of file symlinks": path.join(nm, "lib", "src", "chain.js"),
    "a symlinked directory mid-path": path.join(nm, "lib", "src", "index.js"),
    "a dangling symlink": path.join(nm, "lib", "src", "dangling.js"),
    "a differently cased spelling": path.join(nm, "LIB", "SRC", "index.js"),
    "the other drive-letter case": /^[A-Za-z]:/.test(file)
      ? (file[0] === file[0].toUpperCase() ? file[0].toLowerCase() : file[0].toUpperCase()) +
        file.slice(1)
      : file,
    "a real path": file,
    "a link asked by its real directory": chain,
    dangling,
  };
  // Directory first, then the file; then the file of a directory never asked.
  for (const [shape, asked] of Object.entries(shapes)) {
    expect({ shape, ...outcome(nodeRealpath, path.dirname(asked)) }).toEqual({
      shape,
      ...outcome(fs.realpathSync, path.dirname(asked)),
    });
    expect({ shape, ...outcome(nodeRealpath, asked) }).toEqual({
      shape,
      ...outcome(fs.realpathSync, asked),
    });
  }
  expect(outcome(nodeRealpath, shapes["a dangling symlink"])).toEqual({ code: "ENOENT" });
  expect(nodeRealpath(shapes["a chain of file symlinks"])).toBe(fs.realpathSync(other));
});
