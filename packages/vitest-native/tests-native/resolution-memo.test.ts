import { execFileSync } from "node:child_process";
import fs from "node:fs";
import Module, { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { COLD_IMPORT_BUDGET_MS } from "./support/cold-import";

// The require hook keeps the resolutions it made for the life of the worker, and the
// engine keeps each compiled source keyed by its size and mtime (hooks.mjs,
// transform.mjs). Each case below is a way those could hand back an answer that is no
// longer the one Node, or the file on disk, gives. A module is loaded again here by
// deleting it from require.cache, which is what the hot reset does between test files.
//
// The fixtures live in a fresh temporary directory, under its real path, the spelling
// Node resolves to.
const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "vn-resolution-memo-"));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const write = (rel: string, source: string) => {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, source);
  return file;
};
const exportsPackage = (dir: string, name: string, value: string) => {
  write(`${dir}/node_modules/${name}/package.json`, JSON.stringify({ name, exports: "./i.js" }));
  return write(`${dir}/node_modules/${name}/i.js`, `module.exports = ${JSON.stringify(value)};`);
};
const requireFrom = (dir: string) => createRequire(write(`${dir}/parent.js`, ""));

describe("a resolution held from an earlier require", () => {
  it("is per requiring directory: one request, two nested copies", () => {
    exportsPackage("d1", "nested-q", "one");
    exportsPackage("d2", "nested-q", "two");
    expect(requireFrom("d1")("nested-q")).toBe("one");
    expect(requireFrom("d2")("nested-q")).toBe("two");
  });

  it("is not used for require.resolve with `paths`", () => {
    const a = exportsPackage("pa", "paths-q", "a");
    const b = exportsPackage("pb", "paths-q", "b");
    const req = requireFrom("pc");
    expect(req.resolve("paths-q", { paths: [path.join(root, "pa")] })).toBe(a);
    expect(req.resolve("paths-q", { paths: [path.join(root, "pb")] })).toBe(b);
  });

  it("is per set of conditions", () => {
    write(
      "cd/node_modules/cond-q/package.json",
      JSON.stringify({ name: "cond-q", exports: { "vn-custom": "./a.js", default: "./b.js" } }),
    );
    const a = write("cd/node_modules/cond-q/a.js", "");
    const b = write("cd/node_modules/cond-q/b.js", "");
    const parent = new Module(path.join(root, "cd/parent.js"));
    parent.filename = parent.id;
    parent.paths = (
      Module as unknown as { _nodeModulePaths(dir: string): string[] }
    )._nodeModulePaths(path.join(root, "cd"));
    const resolveWith = (conditions: string[]) =>
      (
        Module as unknown as {
          _resolveFilename(r: string, p: Module, m: boolean, o: object): string;
        }
      )._resolveFilename("cond-q", parent, false, { conditions: new Set(conditions) });
    // `_resolveFilename` honours `options.conditions` on every supported Node (22.22.3+,
    // 24.12+, 26+). The expected answers are plain Node's, asked in a child process that
    // carries none of vitest-native's hooks.
    const plain = JSON.parse(
      execFileSync(
        process.execPath,
        [
          "-e",
          `const M=require("node:module");const p=new M(${JSON.stringify(parent.id)});` +
            `p.filename=p.id;p.paths=M._nodeModulePaths(${JSON.stringify(path.join(root, "cd"))});` +
            `const r=c=>M._resolveFilename("cond-q",p,false,{conditions:new Set(c)});` +
            `console.log(JSON.stringify([r(["require","node","vn-custom"]),r(["require","node"])]))`,
        ],
        { encoding: "utf8", env: { ...process.env, NODE_OPTIONS: "" } },
      ),
    ) as [string, string];
    expect(plain[1]).toBe(b);
    expect(plain[0]).toBe(a);
    expect(resolveWith(["require", "node", "vn-custom"])).toBe(plain[0]);
    expect(resolveWith(["require", "node"])).toBe(plain[1]);
  });

  it("costs no stat for a load from the directory that created the module, and one otherwise", () => {
    const file = exportsPackage("st", "held-q", "held");
    const req = requireFrom("st/a");
    const other = requireFrom("st/b");
    expect(req("held-q")).toBe("held");
    expect(other("held-q")).toBe("held");
    const stat = vi.spyOn(fs, "statSync");
    // The stats of the held file that `run` costs.
    const statsOf = (run: () => void) => {
      const count = () => stat.mock.calls.filter(([f]) => String(f) === file).length;
      const before = count();
      run();
      return count() - before;
    };
    try {
      const again = statsOf(() => {
        for (let i = 0; i < 3; i++) expect(req("held-q")).toBe("held");
      });
      expect(again, "required again from the directory that created it").toBe(0);
      // Node resolves these again. A load is resolved once by Node and, under jest-compat,
      // once before it by the per-file mock step, so its count is the configuration's.
      const elsewhere = statsOf(() => expect(other("held-q")).toBe("held"));
      expect(elsewhere, "required again from another directory").toBeGreaterThan(0);
      const resolved = statsOf(() => expect(req.resolve("held-q")).toBe(file));
      expect(resolved, "require.resolve from the directory that created it").toBe(1);
      delete req.cache[file];
      const reloaded = statsOf(() => expect(req("held-q")).toBe("held"));
      expect(reloaded, "required again after leaving require.cache").toBe(elsewhere);
    } finally {
      stat.mockRestore();
    }
  });

  it("answers from require.cache once its file is removed only where plain Node does", () => {
    // One installed copy, required from two directories; `a` loads it first. The
    // expected answers are plain Node's, from a child process with none of
    // vitest-native's hooks, on its own copy of the same layout.
    const script =
      `const {createRequire}=require("node:module");const fs=require("node:fs");` +
      `const d=process.argv[1];const a=createRequire(d+"/a/parent.js"),b=createRequire(d+"/b/parent.js");` +
      `const o=f=>{try{return String(f())}catch(e){return e.code}};` +
      `const run=()=>[o(()=>a("removed-cached-q")),o(()=>b("removed-cached-q")),o(()=>a.resolve("removed-cached-q"))];` +
      `const before=run();fs.rmSync(d+"/node_modules/removed-cached-q/i.js");` +
      `console.log(JSON.stringify([before,run()]))`;
    const fixture = (dir: string) => {
      const entry = exportsPackage(dir, "removed-cached-q", "cached");
      write(`${dir}/a/parent.js`, "");
      write(`${dir}/b/parent.js`, "");
      return entry;
    };
    fixture("rcn");
    const plain = JSON.parse(
      execFileSync(process.execPath, ["-e", script, path.join(root, "rcn")], {
        encoding: "utf8",
        env: { ...process.env, NODE_OPTIONS: "" },
      }),
    ) as [string[], string[]];
    const entry = fixture("rc");
    expect(plain).toEqual([
      ["cached", "cached", path.join(root, "rcn/node_modules/removed-cached-q/i.js")],
      ["cached", "MODULE_NOT_FOUND", "MODULE_NOT_FOUND"],
    ]);
    const a = requireFrom("rc/a");
    const b = requireFrom("rc/b");
    const outcome = (f: () => unknown) => {
      try {
        return String(f());
      } catch (error) {
        return (error as { code?: string }).code;
      }
    };
    const run = () => [
      outcome(() => a("removed-cached-q")),
      outcome(() => b("removed-cached-q")),
      outcome(() => a.resolve("removed-cached-q")),
    ];
    expect(run()).toEqual([plain[0][0], plain[0][1], entry]);
    fs.rmSync(entry);
    expect(run()).toEqual(plain[1]);
  });

  it("loads the new version of a file rewritten and loaded again through a bare request", () => {
    const entry = exportsPackage("rw", "rewritten-q", "before");
    const req = requireFrom("rw");
    expect(req("rewritten-q")).toBe("before");
    expect(req("rewritten-q")).toBe("before");
    fs.writeFileSync(entry, `module.exports = "after, and longer";`);
    delete req.cache[entry];
    expect(req("rewritten-q")).toBe("after, and longer");
  });

  it("is resolved again once its file is gone, reaching the outer copy as Node does", () => {
    exportsPackage("ro", "removed-q", "outer");
    const inner = exportsPackage("ro/inner", "removed-q", "inner");
    const req = requireFrom("ro/inner");
    expect(req("removed-q")).toBe("inner");
    delete req.cache[inner];
    fs.rmSync(path.join(root, "ro/inner/node_modules"), { recursive: true });
    expect(req("removed-q")).toBe("outer");
  });

  it("is resolved again once its entry file is gone, failing as Node does", () => {
    const entry = exportsPackage("ge", "gone-entry-q", "here");
    const req = requireFrom("ge");
    expect(req("gone-entry-q")).toBe("here");
    delete req.cache[entry];
    // The package stays; only the file its `exports` names is removed.
    fs.rmSync(entry);
    expect(() => req("gone-entry-q")).toThrow(
      expect.objectContaining({ code: "MODULE_NOT_FOUND" }),
    );
  });

  it("is dropped when the source extensions change", () => {
    const update = (globalThis as { __vitest_native_require_hooks_update?: (next: object) => void })
      .__vitest_native_require_hooks_update;
    expect(update, "the native engine's require hooks are installed").toBeTypeOf("function");
    const js = write("se/thing.js", "");
    const ts = write("se/thing.ts", "");
    const req = requireFrom("se");
    // Metro's order: `.js` before `.ts`.
    expect(req.resolve("./thing")).toBe(js);
    const original = JSON.parse(
      process.env.VITEST_NATIVE_SOURCE_EXTS ?? '["js","jsx","json","ts","tsx"]',
    ) as string[];
    try {
      update!({ sourceExts: ["ts", "tsx", "js", "jsx", "json"] });
      expect(req.resolve("./thing")).toBe(ts);
    } finally {
      update!({ sourceExts: original });
    }
    expect(req.resolve("./thing")).toBe(js);
  });
});

describe("a compiled source edited after it was loaded", () => {
  // Loaded through the CommonJS `.ts` hook, which compiles it.
  const load = (file: string) => {
    const req = createRequire(file);
    delete req.cache[file];
    return (req(file) as { edit: string }).edit;
  };

  // The first compile through the hook loads the toolchain, cold on a fresh runner (it has
  // taken 1.8 s on Windows): paid here, so the cases time only their own recompiles.
  beforeAll(() => {
    expect(load(write("edit/warm.ts", 'export const edit: string = "warm";\n'))).toBe("warm");
  }, COLD_IMPORT_BUDGET_MS);

  it("is compiled again when only its mtime changed (same size)", () => {
    const file = write("edit/mtime.ts", 'export const edit: string = "a";\n');
    expect(load(file)).toBe("a");
    const { mtime } = fs.statSync(file);
    fs.writeFileSync(file, 'export const edit: string = "b";\n');
    const later = new Date(mtime.getTime() + 5000);
    fs.utimesSync(file, later, later);
    expect(load(file)).toBe("b");
  });

  it("is compiled again when only its size changed (same mtime)", () => {
    const file = write("edit/size.ts", 'export const edit: string = "a";\n');
    expect(load(file)).toBe("a");
    const { atime, mtime } = fs.statSync(file);
    fs.writeFileSync(file, 'export const edit: string = "bb";\n');
    fs.utimesSync(file, atime, mtime);
    expect(load(file)).toBe("bb");
  });
});
