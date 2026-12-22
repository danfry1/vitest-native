// The project context (src/context.mjs): one validated, frozen description of a project
// that workers read instead of per-setting environment variables (ADR-0003).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CONTEXT_ENV,
  activeLibraryRegistry,
  activeRegistry,
  ESCAPE_HATCHES,
  assertBootContext,
  ensureProjectContext,
  markBootContext,
  projectContext,
  requireProjectContext,
  writeProjectContext,
} from "../src/context.mjs";
import { reactNative } from "../src/index.js";
import { runPluginConfig } from "./plugin-config.js";

const SRC = path.resolve(__dirname, "../src");
const base = { platform: "android" as const, diagnostics: false, projectRoot: path.resolve("/p") };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "vn-context-"));
const fileOf = (ref: string) => ref.slice(0, ref.lastIndexOf("#"));

afterEach(() => vi.restoreAllMocks());

/** Writes a context from its own process, as another run would. */
function writeAsAnotherRun(fields: object, root: string): string {
  const script = `const { writeProjectContext } = await import(${JSON.stringify(
    pathToFileURL(path.join(SRC, "context.mjs")).href,
  )}); process.stdout.write(writeProjectContext(${JSON.stringify(fields)}, ${JSON.stringify(root)}));`;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    encoding: "utf8",
  });
  if (run.status !== 0) throw new Error(run.stderr);
  return run.stdout;
}

describe("the project context", () => {
  it("round-trips typed and frozen, read once per realm", () => {
    const ref = writeProjectContext({ ...base, transform: ["a-lib"], diagnostics: true }, tmp());
    const context = projectContext(ref)!;
    expect(context.transform).toEqual(["a-lib"]);
    expect(context.diagnostics).toBe(true);
    expect(Object.isFrozen(context.transform)).toBe(true);
    expect(projectContext(ref)).toBe(context);
  });

  it("is content-addressed, written 0600, with no temporary file left", () => {
    const root = tmp();
    const a = writeProjectContext(base, root);
    expect(writeProjectContext(base, root)).toBe(a);
    expect(writeProjectContext({ ...base, platform: "ios" }, root)).not.toBe(a);
    if (process.platform !== "win32") expect(fs.statSync(fileOf(a)).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(path.dirname(fileOf(a))).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  it("falls back to the temp directory when the cache cannot be written", () => {
    // A file where the contexts directory goes: unwritable on every platform (a
    // read-only mode is not enforced for directories on Windows).
    const root = tmp();
    fs.writeFileSync(path.join(root, "contexts"), "");
    const ref = writeProjectContext({ ...base, reactNativeVersion: `ro-${Date.now()}` }, root);
    expect(fileOf(ref).startsWith(path.join(os.tmpdir(), "vitest-native-cache"))).toBe(true);
    expect(projectContext(ref)?.platform).toBe("android");
  });

  it("tolerates another run having renamed the same file into place first", () => {
    const root = tmp();
    const real = fs.renameSync;
    vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      real(from, to);
      throw Object.assign(new Error("EPERM"), { code: "EPERM" });
    });
    const ref = writeProjectContext({ ...base, reactNativeVersion: "race" }, root);
    expect(projectContext(ref)?.reactNativeVersion).toBe("race");
  });

  it("removes files older than a week when it writes", () => {
    const root = tmp();
    const old = writeAsAnotherRun({ ...base, reactNativeVersion: "old" }, root);
    const week = (Date.now() - 8 * 24 * 60 * 60 * 1000) / 1000;
    fs.utimesSync(fileOf(old), week, week);
    writeProjectContext({ ...base, reactNativeVersion: "new" }, root);
    expect(fs.existsSync(fileOf(old))).toBe(false);
  });

  it("never prunes a file another run reuses, however old it was", () => {
    // Run B's config has been unchanged for eight days; run A, with another config,
    // writes while B runs. Each is its own process, as two runs are.
    const root = tmp();
    const write = (fields: object) => writeAsAnotherRun(fields, root);
    const b = write({ ...base, reactNativeVersion: "run-b" });
    const old = (Date.now() - 8 * 24 * 60 * 60 * 1000) / 1000;
    fs.utimesSync(fileOf(b), old, old);
    expect(write({ ...base, reactNativeVersion: "run-b" })).toBe(b); // run B starts
    write({ ...base, reactNativeVersion: "run-a" }); // run A starts, and prunes
    expect(projectContext(b)?.reactNativeVersion).toBe("run-b");
  });

  it("is rewritten when the cache is cleared during a run", () => {
    const fields = { ...base, reactNativeVersion: "heal" };
    const ref = writeProjectContext(fields, tmp());
    fs.rmSync(path.dirname(fileOf(ref)), { recursive: true });
    ensureProjectContext(ref, fields);
    fs.writeFileSync(fileOf(ref), "{");
    ensureProjectContext(ref, fields);
    expect(JSON.parse(fs.readFileSync(fileOf(ref), "utf8")).fields).toEqual(fields);
  });

  it("returns null only when no reference is given", () => {
    expect(projectContext("")).toBeNull();
    expect(() => requireProjectContext("")).toThrow(/context is invalid \(missing\)/);
  });

  describe("fails by name, naming the cache path", () => {
    const write = () => writeProjectContext(base, tmp());
    const rewrite = (ref: string, edit: (doc: any) => void) => {
      const doc = JSON.parse(fs.readFileSync(fileOf(ref), "utf8"));
      edit(doc);
      fs.writeFileSync(fileOf(ref), JSON.stringify(doc));
    };
    it("a missing file", () => {
      const ref = write();
      fs.rmSync(fileOf(ref));
      let message = "";
      try {
        projectContext(ref);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toMatch(/\(missing\)/);
      expect(message).toContain(`delete ${path.dirname(fileOf(ref))}`);
    });
    it("a reference without a key", () => {
      expect(() => projectContext("/nowhere.json")).toThrow(/\(missing\)/);
    });
    it("another version", () => {
      const ref = write();
      rewrite(ref, (doc) => (doc.version = 99));
      expect(() => projectContext(ref)).toThrow(/\(version\)/);
    });
    it("a file changed after it was written", () => {
      const ref = write();
      rewrite(ref, (doc) => (doc.fields.platform = "ios"));
      expect(() => projectContext(ref)).toThrow(/\(key\)/);
    });
    const mutations: Record<string, unknown> = {
      platform: "web",
      diagnostics: "yes",
      projectRoot: "relative",
      reactNativeVersion: 81,
      transform: "a-lib",
      sourceExts: [1],
      assetExts: {},
      hotPreserveGlobals: [null],
      hotEsmGeneration: "0",
      registry: "relative.cjs",
      ownership: [],
      projectDirs: "dir",
      requireAliases: [["one"]],
      requireAliasesSkipped: [1],
      presetNames: "x",
      presetConfig: [],
      presetExports: "x",
      presetModules: {},
      presetDisabled: [false],
      knownNativeModules: "Foo",
      nativeModuleSpecs: [],
      nativeModules: "everything",
      surprise: 1,
    };
    for (const [field, value] of Object.entries(mutations)) {
      it(`field ${field}`, () => {
        expect(() => writeProjectContext({ ...base, [field]: value } as never, tmp())).toThrow(
          new RegExp(`\\(schema: ${field}\\)`),
        );
      });
    }
  });
});

describe("one project per hot worker", () => {
  const handle = Symbol.for("vitest-native");
  afterEach(() => delete (globalThis as any)[handle]);

  it("a file from another project fails by name", () => {
    markBootContext("/a.json#a");
    expect(() => assertBootContext("/a.json#a")).not.toThrow();
    expect(() => assertBootContext("/b.json#b")).toThrow(
      /\(project\)[\s\S]*booted for \/a\.json#a/,
    );
  });

  it("the native setup file runs the check for every file, and the hot worker marks it", () => {
    const setup = fs.readFileSync(path.join(SRC, "native/setup.mjs"), "utf8");
    const worker = fs.readFileSync(path.join(SRC, "native/worker.mjs"), "utf8");
    expect(setup).toMatch(/^assertBootContext\(\);$/m);
    expect(worker).toMatch(/^markBootContext\(\);$/m);
  });
});

describe("the Vite side", () => {
  const configure = async (envRoot: string) => {
    const plugin = reactNative({ engine: "mock" }) as any;
    const own = await runPluginConfig(plugin, { root: process.cwd() });
    const other = await runPluginConfig(reactNative({ engine: "mock" }) as any, { root: envRoot });
    await plugin.configResolved({ root: process.cwd() });
    const project = {
      config: { root: process.cwd(), setupFiles: own.test.setupFiles, env: { ...other.test.env } },
    };
    return () => plugin.configureVitest({ vitest: { config: { cliOptions: {} } }, project });
  };

  it("refuses a project handed another project's context", async () => {
    const run = await configure(path.join(process.cwd(), "tests"));
    expect(run).toThrow(/context is invalid \(project\)[\s\S]*was handed the context for/);
  });

  it("accepts its own", async () => {
    const run = await configure(process.cwd());
    expect(run).not.toThrow();
  });

  // Windows spells one directory both `RUNNER~1` and `runneradmin`; a symlink gives
  // the same two spellings on every platform.
  it("accepts its own under another spelling of the same directory", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vn-ctx-spelling-"));
    const link = path.join(dir, "link");
    fs.symlinkSync(process.cwd(), link, "junction");
    try {
      const run = await configure(link);
      expect(run).not.toThrow();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("variables the context replaced", () => {
  it("warns once, by name, when one is still set", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("VITEST_NATIVE_PLATFORM", "android");
    try {
      vi.resetModules();
      const { reactNative: fresh } = await import("../src/index.js");
      await runPluginConfig(fresh({ engine: "mock" }), { root: process.cwd() });
      await runPluginConfig(fresh({ engine: "mock" }), { root: process.cwd() });
    } finally {
      vi.unstubAllEnvs();
    }
    const said = warn.mock.calls
      .map((c) => String(c[0]))
      .filter((m) => m.includes("no longer read"));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain("VITEST_NATIVE_PLATFORM");
  });
});

describe("worker code reads no other VITEST_NATIVE_ names", () => {
  // Main-process modules, which may name the retired variables (to warn about them).
  const MAIN_PROCESS = new Set(["plugin.ts", "native/apply.ts", "native/pool.ts"]);
  const ALLOWED = new Set([CONTEXT_ENV, ...ESCAPE_HATCHES]);
  // `*`, not `+`: the bare prefix is how a name gets built (`"VITEST_NATIVE_" + x`,
  // a template literal, a startsWith filter), so it is flagged too.
  const NAME = /VITEST_NATIVE_[A-Z0-9_]*/g;
  const ENV_CONSTANT = /\b[A-Z][A-Z0-9_]*_ENV\b/g;
  const offences = (rel: string, source: string) => [
    ...[...source.matchAll(NAME)].filter((m) => !ALLOWED.has(m[0])).map((m) => `${rel}: ${m[0]}`),
    ...[...source.matchAll(ENV_CONSTANT)]
      // SHARE_ENV is Node's worker_threads constant, not a variable's name.
      .filter(
        (m) =>
          !["CONTEXT_ENV", "NODE_ENV", "BABEL_ENV", "HOT_WORKER_ENV", "SHARE_ENV"].includes(m[0]),
      )
      .map((m) => `${rel}: ${m[0]}`),
  ];
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else files.push(full);
    }
  };
  walk(SRC);

  it("in any source file a worker loads, of any extension", () => {
    const found: string[] = [];
    for (const file of files) {
      const rel = path.relative(SRC, file).split(path.sep).join("/");
      if (MAIN_PROCESS.has(rel) || rel.startsWith("cli/")) continue;
      found.push(...offences(rel, fs.readFileSync(file, "utf8")));
    }
    expect(found).toEqual([]);
  });

  it("in the code the plugin generates for workers", async () => {
    const plugin = reactNative({ engine: "mock", diagnostics: true }) as any;
    await runPluginConfig(plugin, { root: process.cwd() });
    await plugin.configResolved({ root: process.cwd() });
    const ids = ["react-native-reanimated", "react-native-reanimated/lib/Unknown"]
      .map((source) => plugin.resolveId(source, undefined))
      .filter(Boolean);
    expect(ids.length).toBeGreaterThan(0);
    const found = ids.flatMap((id: string) => offences(id, String(plugin.load(id) ?? "")));
    expect(found).toEqual([]);
  });

  it("can see a name or a constant (negative control)", () => {
    expect(offences("x", "process.env.VITEST_NATIVE_PLATFORM")).toHaveLength(1);
    expect(offences("x", 'const KNOWN_ENV = "x"; process.env[KNOWN_ENV]')).toHaveLength(2);
    expect(offences("x", 'process.env["VITEST_NATIVE_" + name]')).toHaveLength(1);
    expect(offences("x", "process.env[`VITEST_NATIVE_${name}`]")).toHaveLength(1);
    expect(
      offences("x", 'Object.keys(process.env).filter((k) => k.startsWith("VITEST_NATIVE_"))'),
    ).toHaveLength(1);
  });
});

describe("the ESM loader takes diagnostics from the context", () => {
  it("bakes the context's diagnostics into a preset subpath module", async () => {
    const loader = await import("../src/native/loader.mjs");
    const source = (diagnostics: boolean) => {
      loader.initialize({
        projectRoot: process.cwd(),
        presetExports: { "some-preset-lib": ["Thing"] },
        context: writeProjectContext({ ...base, projectRoot: process.cwd(), diagnostics }, tmp()),
      });
      return String(
        loader.loadSync("vitest-native-preset:some-preset-lib/lib/Missing", {}, () => {
          throw new Error("unreachable");
        }).source,
      );
    };
    expect(source(true)).toContain("if (!_hit && true)");
    expect(source(false)).toContain("if (!_hit && false)");
  });
});

describe("a registry compiling in the background", () => {
  const scratch = () =>
    fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "vn-active-registry-"));

  it("is not active while its metadata is missing, and is once it is published", () => {
    const dir = scratch();
    try {
      const file = path.join(dir, "rn-ios-missing.cjs");
      expect(activeRegistry({ registryPending: { file, since: 0 } })).toBeNull();
      const later = path.join(dir, "rn-ios-landed.cjs");
      fs.writeFileSync(later, "");
      fs.writeFileSync(`${later}.json`, "{}");
      expect(activeRegistry({ registryPending: { file: later, since: 0 } })).toBe(later);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("takes a hand-off only when it names a registry of this run's folder, named for its platform", () => {
    // A hand-off left by a killed run that reused the path (the same pid) may name anything.
    const dir = scratch();
    const other = scratch();
    try {
      const own = path.join(dir, "rn-ios-0123abcd.cjs");
      const lib = path.join(dir, "lib-ios-0123abcd.cjs");
      const foreign = path.join(other, "rn-ios-0123abcd.cjs");
      for (const file of [
        own,
        lib,
        foreign,
        path.join(dir, "rn-android-0a.cjs"),
        path.join(dir, "evil.cjs"),
      ])
        fs.writeFileSync(file, "");
      const decide = (name: string, handedOff: unknown) => {
        const handoff = path.join(dir, `${name}.json`);
        fs.writeFileSync(handoff, JSON.stringify(handedOff));
        // Its own pending file each time: a realm keeps its first decision for one.
        const context = {
          platform: "ios",
          registryPending: { file: path.join(dir, `rn-ios-${name}.cjs`), since: 0, handoff },
        } as never;
        return [activeRegistry(context), activeLibraryRegistry(context)];
      };
      expect(decide("a", { registry: foreign })).toEqual([null, null]);
      expect(decide("b", { registry: path.join(dir, "evil.cjs") })).toEqual([null, null]);
      expect(decide("c", { registry: path.join(dir, "rn-android-0a.cjs") })).toEqual([null, null]);
      expect(
        decide("d", { registry: own, libraryRegistry: path.join(other, "lib-ios-0a.cjs") }),
      ).toEqual([own, null]);
      expect(decide("e", { registry: own, libraryRegistry: lib })).toEqual([own, lib]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(other, { recursive: true, force: true });
    }
  });

  // A directory this process cannot search: EACCES, not absence. Windows has no such
  // mode, and root ignores it.
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "reports an error reading the metadata other than its absence",
    () => {
      const dir = scratch();
      const locked = path.join(dir, "locked");
      fs.mkdirSync(locked);
      fs.chmodSync(locked, 0o000);
      try {
        const file = path.join(locked, "rn-ios-x.cjs");
        expect(() => activeRegistry({ registryPending: { file, since: 0 } })).toThrow(
          expect.objectContaining({ code: "EACCES" }),
        );
      } finally {
        fs.chmodSync(locked, 0o700);
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

describe("experimental.nodeMocks", () => {
  const warnings = async (engine: "mock" | "native") => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await runPluginConfig(reactNative({ engine, experimental: { nodeMocks: true } }) as any, {
      root: process.cwd(),
    });
    return warn.mock.calls.map(([m]) => String(m)).filter((m) => m.includes("nodeMocks"));
  };

  it("says it is ignored under the mock engine", async () => {
    expect(await warnings("mock")).toEqual([expect.stringMatching(/engine:'native' only/)]);
  });

  it("is quiet under the native engine", async () => {
    expect(await warnings("native")).toEqual([]);
  });

  it("is on in the worker context under ownershipModel 'resolution', and only as asked otherwise", async () => {
    const fieldsFor = async (experimental: object) => {
      const out = await runPluginConfig(reactNative({ engine: "native", experimental }) as any, {
        root: process.cwd(),
      });
      const ref = out.test.env[CONTEXT_ENV];
      return JSON.parse(fs.readFileSync(fileOf(ref), "utf8")).fields;
    };
    expect((await fieldsFor({ ownershipModel: "resolution" })).nodeMocks).toBe(true);
    expect((await fieldsFor({ ownershipModel: "resolver" })).nodeMocks).toBeUndefined();
    expect((await fieldsFor({})).nodeMocks).toBeUndefined();
    expect((await fieldsFor({ nodeMocks: true })).nodeMocks).toBe(true);
  });
});
