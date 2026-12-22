/**
 * Disk-cache behavior of the native-engine transform: project-local cache
 * location, content-hash keying, and no Babel at all on warm caches.
 */
import { beforeAll, describe, it, expect, vi } from "vitest";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
// @ts-expect-error — runtime .mjs, no types
import {
  carriesSourceMap,
  transformRN,
  transformCacheDir,
  cacheRootFor,
} from "../src/native/transform.mjs";
import { transformEntry } from "./support/transform-entry.js";
import { COLD_TRANSFORM_BUDGET_MS, warmTransform } from "./support/warm-transform.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
function findUp(rel: string, start: string): string {
  let dir = start;
  for (;;) {
    const candidate = path.join(dir, rel);
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error(`${rel} not found from ${start}`);
    dir = parent;
  }
}
const projectRoot = path.dirname(findUp("package.json", HERE));

// Each test file starts its own Babel worker; none of its tests should pay that start.
beforeAll(() => warmTransform(transformRN, projectRoot), COLD_TRANSFORM_BUDGET_MS);

describe("cacheRootFor", () => {
  it("prefers the project's node_modules/.cache when node_modules exists", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vn-cacheroot-"));
    try {
      fs.mkdirSync(path.join(tmp, "node_modules"));
      const root = cacheRootFor(tmp);
      expect(root).toBe(path.join(tmp, "node_modules", ".cache", "vitest-native"));
      expect(fs.existsSync(root)).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("uses the nearest node_modules above a project that has none of its own", () => {
    // A hoisted monorepo package, or a Vitest project rooted in a subdirectory. Its
    // cache belongs with the install it uses: in tmpdir, outside the project, the
    // precompiled registry could not resolve React Native's deep self-imports.
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vn-cacheroot-"));
    try {
      fs.mkdirSync(path.join(tmp, "node_modules", "react-native"), { recursive: true });
      fs.writeFileSync(path.join(tmp, "node_modules", "react-native", "package.json"), "{}");
      // A node_modules in between that holds something else is not the install.
      fs.mkdirSync(path.join(tmp, "packages", "node_modules"), { recursive: true });
      const project = path.join(tmp, "packages", "app");
      fs.mkdirSync(project, { recursive: true });
      expect(cacheRootFor(project)).toBe(path.join(tmp, "node_modules", ".cache", "vitest-native"));
      expect(fs.existsSync(path.join(project, "node_modules"))).toBe(false);
      expect(fs.existsSync(path.join(tmp, "packages", "node_modules", ".cache"))).toBe(false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("does not adopt an ancestor node_modules without React Native", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vn-cacheroot-"));
    try {
      fs.mkdirSync(path.join(tmp, "node_modules"));
      const project = path.join(tmp, "app");
      fs.mkdirSync(project);
      expect(cacheRootFor(project)).toBe(path.join(os.tmpdir(), "vitest-native-cache"));
      expect(fs.existsSync(path.join(tmp, "node_modules", ".cache"))).toBe(false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("falls back to tmpdir when node_modules is absent", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vn-cacheroot-"));
    try {
      const root = cacheRootFor(tmp);
      expect(root).toBe(path.join(os.tmpdir(), "vitest-native-cache"));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("transform disk cache", () => {
  // Exact-key assertions, not directory-entry counts: other test files
  // transform into the same shared project cache dir from parallel workers,
  // so counting entries races. The expected key mirrors the implementation's
  // sha1(platform, path, content) scheme, plus the source-map token for a file outside
  // node_modules (whose output carries an inline map).
  const diskKeyFor = (platform: string, file: string, src: string) => {
    const hash = crypto
      .createHash("sha1")
      .update(platform)
      .update("\0")
      .update(file)
      .update("\0")
      .update(src);
    if (carriesSourceMap(file)) hash.update("\0inline-source-map-2");
    return hash.digest("hex");
  };

  /** The code in a disk entry, without the last line that says it is whole. */
  const codeIn = (entry: string) => fs.readFileSync(entry, "utf8").replace(/\n[^\n]*$/, "");

  it("keys entries by path + content, not mtime — CI-restore friendly", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vn-contentkey-"));
    try {
      const src = `// @flow\n// ${crypto.randomUUID()}\ntype T = string;\nmodule.exports = (x: T) => x;`;
      const fileA = path.join(dir, "a.js");
      fs.writeFileSync(fileA, src);
      transformRN(fileA, src, projectRoot);
      const cacheDir = transformCacheDir(projectRoot);
      expect(cacheDir).toBeTruthy();
      const entryA = path.join(cacheDir, diskKeyFor("ios", fileA, src) + ".js");
      expect(fs.existsSync(entryA)).toBe(true);
      const writtenAt = fs.statSync(entryA).mtimeMs;

      // Same path + same content with a DIFFERENT source mtime (fresh install,
      // Docker mtime normalization, CI cache restore) hits the SAME disk
      // entry: it is read, not rewritten.
      const later = new Date(Date.now() + 5000);
      fs.utimesSync(fileA, later, later);
      transformRN(fileA, src, projectRoot);
      expect(fs.statSync(entryA).mtimeMs).toBe(writtenAt);

      // Identical content at a DIFFERENT path gets its OWN entry: Babel output
      // can embed the filename (the preset's dev JSX transform writes
      // _jsxFileName when NODE_ENV isn't test/production), so sharing an entry
      // across paths could serve file A's identity as file B's.
      const fileB = path.join(dir, "b.js");
      fs.writeFileSync(fileB, src);
      transformRN(fileB, src, projectRoot);
      const entryB = path.join(cacheDir, diskKeyFor("ios", fileB, src) + ".js");
      expect(entryB).not.toBe(entryA);
      expect(fs.existsSync(entryB)).toBe(true);

      // The cache directory name carries preset + babel versions + Babel env.
      expect(path.basename(cacheDir)).toMatch(/^transform-.+-b.+-v\d+$/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it(
    "never shows a reader the entry another thread is still writing",
    async () => {
      // Worker threads share a pid, and each has its own copy of this module. Two of them
      // compile the same files in the same order on a cold cache, so a temporary name made
      // of the pid and a counter was the same in both: the second thread's open emptied the
      // file the first was publishing, and a third thread loaded a module with no exports.
      type Transform = { transformRN: typeof transformRN };
      const threads: Transform[] = [];
      for (let i = 0; i < 2; i++) {
        vi.resetModules();
        threads.push((await import("../src/native/transform.mjs")) as Transform);
      }
      const [first, second] = threads;
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vn-two-threads-"));
      const { renameSync, writeFileSync } = fs;
      const spies: { mockRestore(): void }[] = [];
      try {
        const file = path.join(dir, "mod.js");
        const src = `// @flow\n// ${crypto.randomUUID()}\ntype T = string;\nmodule.exports = (x: T) => x;`;
        writeFileSync(file, src);
        const entry = path.join(
          transformCacheDir(projectRoot),
          diskKeyFor("ios", file, src) + ".js",
        );
        const read: string[] = [];
        let publish: (() => void) | undefined;
        spies.push(
          vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
            if (to !== entry || publish) return renameSync(from, to);
            // The first thread has written its file and is about to publish it.
            publish = () => renameSync(from, to);
            second.transformRN(file, src, projectRoot);
          }),
          vi.spyOn(fs, "writeFileSync").mockImplementation((to, data, options) => {
            if (!publish || !String(to).startsWith(entry)) return writeFileSync(to, data, options);
            // The second thread has opened its file and not written it yet.
            const fd = fs.openSync(to as string, "w");
            publish();
            read.push(codeIn(entry));
            fs.writeSync(fd, data as string);
            fs.closeSync(fd);
          }),
        );
        const out = first.transformRN(file, src, projectRoot);
        expect(out).toContain("module.exports");
        expect(read).toEqual([out]);
        expect(
          fs.readdirSync(path.dirname(entry)).filter((f) => f.startsWith(path.basename(entry))),
        ).toEqual([path.basename(entry)]);
      } finally {
        for (const spy of spies) spy.mockRestore();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
    COLD_TRANSFORM_BUDGET_MS,
  );

  it(
    "compiles a file again when its cache entry is damaged",
    async () => {
      // What a crash or a power loss leaves behind.
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vn-damaged-entry-"));
      try {
        const file = path.join(dir, "mod.js");
        const src = `// @flow\n// ${crypto.randomUUID()}\ntype T = string;\nmodule.exports = (x: T) => x;`;
        fs.writeFileSync(file, src);
        const out = transformRN(file, src, projectRoot);
        expect(out).toContain("module.exports");
        const entry = path.join(
          transformCacheDir(projectRoot),
          diskKeyFor("ios", file, src) + ".js",
        );
        const whole = fs.readFileSync(entry, "utf8");
        expect(whole).toBe(transformEntry(out));
        const damaged = {
          empty: "",
          half: whole.slice(0, whole.length / 2),
          "one character short": whole.slice(0, -1),
          zeros: "\0".repeat(whole.length),
          "from a version that wrote no last line": out,
        };
        for (const [name, contents] of Object.entries(damaged)) {
          fs.writeFileSync(entry, contents);
          // The next worker, with nothing in memory.
          vi.resetModules();
          const next = (await import("../src/native/transform.mjs")) as {
            transformRN: typeof transformRN;
          };
          expect(next.transformRN(file, src, projectRoot), name).toBe(out);
          expect(fs.readFileSync(entry, "utf8"), name).toBe(whole);
        }
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
    COLD_TRANSFORM_BUDGET_MS,
  );

  it("serves a file of types from the cache, though it compiles to nothing", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vn-types-only-"));
    try {
      const file = path.join(dir, "types.ts");
      const src = `// ${crypto.randomUUID()}\nexport type A = string;`;
      fs.writeFileSync(file, src);
      const out = transformRN(file, src, projectRoot);
      expect(out.trim()).toBe("");
      // The next worker, with nothing in memory: a miss would compile and write it again.
      vi.resetModules();
      const next = (await import("../src/native/transform.mjs")) as {
        transformRN: typeof transformRN;
      };
      const write = vi.spyOn(fs, "writeFileSync");
      try {
        expect(next.transformRN(file, src, projectRoot)).toBe(out);
        expect(write).not.toHaveBeenCalled();
      } finally {
        write.mockRestore();
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not start Babel when every file is served from the disk cache", () => {
    // Two subprocesses sharing the disk cache: the first (cold) must start Babel's
    // thread; the second (warm) must serve from disk without starting it or loading
    // Babel on its own thread.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vn-lazybabel-"));
    try {
      const file = path.join(dir, "mod.js");
      // Unique content per test invocation: the disk cache is content-keyed and
      // shared across runs, so a constant source would make the "cold" run warm.
      fs.writeFileSync(
        file,
        `// @flow\n// ${crypto.randomUUID()}\ntype Q = number;\nmodule.exports = (q: Q) => q + 1;`,
      );
      const script = `
        import { transformRN } from ${JSON.stringify(
          // file:// URL, not a raw path: Windows absolute paths ("D:\\…") are
          // rejected by Node's ESM loader as an unsupported URL scheme.
          pathToFileURL(path.join(projectRoot, "src", "native", "transform.mjs")).href,
        )};
        import fs from "node:fs";
        import diagnostics from "node:diagnostics_channel";
        let threads = 0;
        diagnostics.subscribe("worker_threads", () => threads++);
        const file = ${JSON.stringify(file)};
        transformRN(file, fs.readFileSync(file, "utf8"), ${JSON.stringify(projectRoot)});
        const { default: Module } = await import("node:module");
        // The version read (@babel/core/package.json) is cheap and expected on
        // both runs; "loaded" means Babel's actual entry module was required.
        const loadedBabel = Object.keys(Module._cache ?? {}).some(
          (p) => p.includes(${JSON.stringify(path.join("@babel", "core") + path.sep)}) &&
            !p.endsWith("package.json"),
        );
        console.log("BABEL_LOADED=" + (loadedBabel || threads > 0));
      `;
      const run = () =>
        execFileSync(process.execPath, ["--input-type=module", "-e", script], {
          encoding: "utf8",
        });
      const cold = run();
      expect(cold).toContain("BABEL_LOADED=true");
      const warm = run();
      expect(warm).toContain("BABEL_LOADED=false");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
