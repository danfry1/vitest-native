import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import Module, { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
// @ts-expect-error — internal runtime .mjs, intentionally not public API
import {
  COLD_WAIT_NOTICE_MS,
  _resetColdWaitNotice,
  _resetFailedRegistries,
  _setRegistryBuildOptions,
  buildRegistryFor,
  compileRegistryInChild,
  isCI,
  registryWaitForced,
  settleRegistryBuilds,
  startRegistryBuild,
} from "../src/native/registry-process.mjs";
import { reactNative } from "../src/index.js";
import { runPluginConfig } from "./plugin-config.js";
import { contextOf } from "./project-context-helpers.js";
// @ts-expect-error — internal runtime .mjs, intentionally not public API
import { lowerPriority, runBoundedProcess } from "../src/native/bounded-process.mjs";
import { installCjsBridge, uninstallCjsBridge } from "../src/cjs-bridge.js";
// @ts-expect-error — internal runtime .mjs, intentionally not public API
import { registryKey, registryLocation } from "../src/native/registry.mjs";
import { activeRegistry } from "../src/context.mjs";

const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "vn-registry-process-"));
afterAll(() => fs.rmSync(fixtureRoot, { recursive: true, force: true }));

function compiler(name: string, source: string): string {
  const file = path.join(fixtureRoot, `${name}.mjs`);
  fs.writeFileSync(file, source);
  return file;
}

const respond = `
  import fs from "node:fs";
  const options = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
  fs.writeSync(3, JSON.stringify({
    ok: true,
    registryFile: options.registryFile,
    received: options,
  }));
`;

describe("bounded registry compiler process", () => {
  it("keeps a production warm cache hit spawn-free", async () => {
    const root = fs.mkdtempSync(path.join(fixtureRoot, "warm-"));
    const nodeModules = path.join(root, "node_modules");
    fs.mkdirSync(nodeModules);
    const manifestFile = path.join(root, "package.json");
    fs.writeFileSync(manifestFile, JSON.stringify({ name: "warm-cache" }));
    const options = {
      projectRoot: root,
      platform: "ios",
      reactNativeVersion: "0.87.0",
      assetExts: ["png"],
      diagnostics: false,
    };
    const key = registryKey(options) as string;
    const registryDir = path.join(nodeModules, ".cache", "vitest-native", "registry");
    fs.mkdirSync(registryDir, { recursive: true });
    const registryFile = path.join(registryDir, `rn-ios-${key}.cjs`);
    fs.writeFileSync(registryFile, "module.exports = {};\n");
    const stat = fs.statSync(manifestFile);
    fs.writeFileSync(
      `${registryFile}.json`,
      JSON.stringify({
        key,
        count: 1,
        size: fs.statSync(registryFile).size,
        manifest: [[manifestFile, stat.mtimeMs, stat.size]],
      }),
    );
    let compilerCalls = 0;

    const result = await buildRegistryFor(options, async () => {
      compilerCalls++;
      throw new Error("warm cache launched the compiler");
    });

    expect(result).toEqual({ registry: registryFile, libraryRegistry: null });

    // A library entry that does not resolve keeps React Native's warm registry, and
    // launches nothing: a build would fail the same way.
    const withLibrary = await buildRegistryFor(
      { ...options, libraryEntries: ["not-installed-library"] },
      async () => {
        compilerCalls++;
        throw new Error("an unresolvable library entry launched the compiler");
      },
    );
    expect(withLibrary).toEqual({ registry: registryFile, libraryRegistry: null });
    expect(compilerCalls).toBe(0);

    // A crash after the rename can leave the file cut short beside metadata that is whole.
    // Served, every worker would load React Native file by file, on every run.
    fs.writeFileSync(registryFile, "");
    await buildRegistryFor(options, async () => {
      compilerCalls++;
      return { ok: false, error: "not built here" };
    });
    expect(compilerCalls).toBe(1);
  });

  it("uses a private protocol channel so compiler stdout cannot corrupt the result", async () => {
    const file = compiler(
      "success-with-stdout",
      `process.stdout.write("third-party compiler notice\\n");${respond}`,
    );
    const result = await compileRegistryInChild(file, { registryFile: "/cache/rn.cjs" });

    expect(result).toMatchObject({
      ok: true,
      registryFile: "/cache/rn.cjs",
      received: { registryFile: "/cache/rn.cjs" },
      heapMb: 96,
      attempts: 1,
    });
  });

  it("does not retry an ordinary compiler failure", async () => {
    const file = compiler(
      "ordinary-failure",
      `
        import fs from "node:fs";
        fs.readFileSync(process.argv[2], "utf8");
        fs.writeSync(3, JSON.stringify({ ok: false, error: "bad transform" }));
        process.exitCode = 1;
      `,
    );
    const result = await compileRegistryInChild(file, {});

    expect(result).toMatchObject({
      ok: false,
      oom: false,
      error: "bad transform",
      heapMb: 96,
      attempts: 1,
    });
  });

  it("retries exactly once at the larger cap after a genuine V8 heap OOM", async () => {
    const file = compiler(
      "oom-then-success",
      `
        import fs from "node:fs";
        fs.readFileSync(process.argv[2], "utf8");
        const heap = Number(process.execArgv[0].split("=")[1]);
        if (heap < 64) {
          process.stderr.write("FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory\\n");
          process.exitCode = 1;
        } else {
          fs.writeSync(3, JSON.stringify({ ok: true, registryFile: "/cache/retry.cjs" }));
        }
      `,
    );
    const result = await compileRegistryInChild(file, {}, { initialHeapMb: 32, retryHeapMb: 64 });

    expect(result).toMatchObject({
      ok: true,
      registryFile: "/cache/retry.cjs",
      heapMb: 64,
      attempts: 2,
    });
  });

  it("gives a helper its input in a file and no stdin, so nothing to it can hold this process open", async () => {
    // A pending stdin.end() to a helper held the event loop open; on Windows until the
    // system had torn a stopped helper down, seconds on a loaded machine.
    const dir = fs.mkdtempSync(path.join(fixtureRoot, "input-"));
    const file = compiler("echo-input", `${respond}`);
    let child: ReturnType<typeof spawn> | undefined;
    const result = await runBoundedProcess(
      file,
      { registryFile: "x.cjs", projectRoot: "/p" },
      {
        initialHeapMb: 64,
        retryHeapMb: 64,
        inputDir: dir,
        spawnProcess: (...args: Parameters<typeof spawn>) => (child = spawn(...args)),
      },
    );
    expect(result).toMatchObject({
      ok: true,
      received: { registryFile: "x.cjs", projectRoot: "/p" },
    });
    expect(child!.stdin).toBeNull();
    expect(fs.readdirSync(path.join(dir, "helper-input"))).toEqual([]);
  });

  it("removes the input file however the helper ends", async () => {
    const dir = fs.mkdtempSync(path.join(fixtureRoot, "cleanup-"));
    const left = () => fs.readdirSync(path.join(dir, "helper-input"));
    const base = { initialHeapMb: 64, retryHeapMb: 64, inputDir: dir };
    const idle = compiler("idle", `setInterval(() => {}, 1_000);`);

    // Answered.
    await runBoundedProcess(compiler("answers", respond), {}, base);
    expect(left()).toEqual([]);
    // Stopped.
    const controller = new AbortController();
    const stopped = runBoundedProcess(idle, {}, { ...base, signal: controller.signal });
    await vi.waitFor(() => expect(left()).toHaveLength(1));
    controller.abort();
    expect(await stopped).toMatchObject({ cancelled: true });
    expect(left()).toEqual([]);
    // Timed out.
    expect(await runBoundedProcess(idle, {}, { ...base, timeoutMs: 100 })).toMatchObject({
      ok: false,
      error: expect.stringContaining("exceeded 100ms"),
    });
    expect(left()).toEqual([]);
    // Could not start.
    const failed = await runBoundedProcess(
      idle,
      {},
      {
        ...base,
        spawnProcess: () => {
          throw new Error("spawn unavailable");
        },
      },
    );
    expect(failed).toMatchObject({ ok: false, error: "spawn unavailable" });
    expect(left()).toEqual([]);
    // Threw: a priority os.setPriority rejects outright.
    await expect(runBoundedProcess(idle, {}, { ...base, priority: 999 })).rejects.toThrow();
    expect(left()).toEqual([]);
  });

  it("removes this host's old input files whose writer has died, and no others", async () => {
    // A run killed outright cannot remove its helper's input; a later one does. Another
    // host's process ids mean nothing here (a project directory shared by containers),
    // and a recent file may still be about to be read.
    const dir = fs.mkdtempSync(path.join(fixtureRoot, "orphans-"));
    const inputs = path.join(dir, "helper-input");
    fs.mkdirSync(inputs);
    const ended = spawn(process.execPath, ["-e", ""]);
    await new Promise((done) => ended.on("exit", done));
    const host = os
      .hostname()
      .replace(/[^a-z0-9]+/gi, "-")
      .toLowerCase();
    const name = (onHost: string, pid: number) =>
      ["compiler", onHost, pid, crypto.randomUUID(), "json"].join(".");
    const old = new Date(Date.now() - 60 * 60_000);
    const files = {
      deadOld: name(host, ended.pid!),
      deadFresh: name(host, ended.pid!),
      liveOld: name(host, process.ppid),
      otherHostOld: name(`${host}-elsewhere`, ended.pid!),
    };
    for (const [kind, file] of Object.entries(files)) {
      fs.writeFileSync(path.join(inputs, file), "{}");
      if (kind !== "deadFresh") fs.utimesSync(path.join(inputs, file), old, old);
    }
    await runBoundedProcess(
      compiler("answers-again", respond),
      {},
      {
        initialHeapMb: 64,
        retryHeapMb: 64,
        inputDir: dir,
      },
    );
    expect(fs.readdirSync(inputs).sort()).toEqual(
      [files.deadFresh, files.liveOld, files.otherHostOld].sort(),
    );
  });

  it("gives concurrent helpers input files of their own", async () => {
    const dir = fs.mkdtempSync(path.join(fixtureRoot, "concurrent-"));
    const file = compiler(
      "names-input",
      `import fs from "node:fs";
       fs.writeSync(3, JSON.stringify({ ok: true, file: process.argv[2], input: JSON.parse(fs.readFileSync(process.argv[2], "utf8")) }));`,
    );
    const results = await Promise.all(
      [1, 2, 3, 4].map((n) =>
        runBoundedProcess(file, { n }, { initialHeapMb: 64, retryHeapMb: 64, inputDir: dir }),
      ),
    );
    expect(results.map((r) => r.input.n)).toEqual([1, 2, 3, 4]);
    expect(new Set(results.map((r) => r.file)).size).toBe(4);
    for (const r of results) expect(path.dirname(r.file)).toBe(path.join(dir, "helper-input"));
    expect(fs.readdirSync(path.join(dir, "helper-input"))).toEqual([]);
  });

  it("kills and reports a compiler that exceeds its deadline", async () => {
    const file = compiler(
      "timeout",
      `
        import fs from "node:fs";
        fs.readFileSync(process.argv[2], "utf8");
        setInterval(() => {}, 1_000);
      `,
    );
    const result = await compileRegistryInChild(file, {}, { timeoutMs: 100 });

    expect(result).toMatchObject({ ok: false, oom: false, attempts: 1 });
    expect(result.error).toContain("exceeded 100ms");
  });

  it("turns a synchronous spawn failure into a structured result", async () => {
    const result = await compileRegistryInChild(
      "ignored.mjs",
      {},
      {
        spawnProcess() {
          throw new Error("spawn unavailable");
        },
      },
    );

    expect(result).toMatchObject({
      ok: false,
      oom: false,
      error: "spawn unavailable",
      attempts: 1,
    });
  });
});

describe("background registry build", () => {
  // A project whose cache misses: no metadata has been published for its key.
  function coldOptions(name: string) {
    const root = fs.mkdtempSync(path.join(fixtureRoot, `${name}-`));
    fs.mkdirSync(path.join(root, "node_modules"));
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name }));
    return { projectRoot: root, platform: "ios", reactNativeVersion: "0.0.0", diagnostics: false };
  }

  /** A compiler that runs until it is aborted, or until `finish` is called. */
  function heldCompiler(error = "finished without a registry") {
    const calls: { signal?: AbortSignal; priority?: number }[] = [];
    const finishers: (() => void)[] = [];
    const run = (
      _file: string,
      _options: unknown,
      // buildRegistryFor passes no control: it waits, and is never cancelled.
      control: { signal?: AbortSignal; priority?: number } = {},
    ) => {
      calls.push(control);
      return new Promise<{ ok: boolean; cancelled?: boolean; error?: string }>((resolve) => {
        finishers.push(() => resolve({ ok: false, error }));
        control.signal?.addEventListener("abort", () => resolve({ ok: false, cancelled: true }));
      });
    };
    // Ends every compile started so far.
    return { compiler: run, calls, finish: () => finishers.splice(0).forEach((end) => end()) };
  }

  describe("notice while a cold run waits (#913)", () => {
    const NOTICE = /building the precompiled module registry/;
    /** The notices printed so far, and the spy to restore. */
    function watchNotices() {
      _resetColdWaitNotice();
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      return {
        notices: () => warn.mock.calls.filter(([line]) => NOTICE.test(String(line))),
        restore: () => warn.mockRestore(),
      };
    }

    it("prints one line to stderr once a held compile outlasts the threshold", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const watch = watchNotices();
      try {
        const held = heldCompiler();
        const waiting = buildRegistryFor(coldOptions("slow-wait"), held.compiler);
        await vi.advanceTimersByTimeAsync(COLD_WAIT_NOTICE_MS - 1);
        expect(held.calls).toHaveLength(1);
        expect(watch.notices()).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(1);
        expect(watch.notices()).toHaveLength(1);
        // Still waiting, still one line.
        await vi.advanceTimersByTimeAsync(COLD_WAIT_NOTICE_MS * 10);
        expect(watch.notices()).toHaveLength(1);
        // The wait then ends as before: here a failed compile, so per-file loading.
        held.finish();
        await vi.runAllTimersAsync();
        expect(await waiting).toBeNull();
        expect(watch.notices()).toHaveLength(1);
      } finally {
        watch.restore();
        vi.useRealTimers();
      }
    });

    it("prints one line for the run when several projects wait at once", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const watch = watchNotices();
      try {
        // ios and android on a cold cache: two entries, two compiles, one line.
        const ios = heldCompiler();
        const android = heldCompiler();
        const waits = [
          buildRegistryFor(coldOptions("both-ios"), ios.compiler),
          buildRegistryFor(
            { ...coldOptions("both-android"), platform: "android" },
            android.compiler,
          ),
        ];
        await vi.advanceTimersByTimeAsync(COLD_WAIT_NOTICE_MS * 2);
        expect(ios.calls).toHaveLength(1);
        expect(android.calls).toHaveLength(1);
        expect(watch.notices()).toHaveLength(1);
        ios.finish();
        android.finish();
        await vi.runAllTimersAsync();
        await Promise.all(waits);
        expect(watch.notices()).toHaveLength(1);
      } finally {
        watch.restore();
        vi.useRealTimers();
      }
    });

    it("never keeps the process alive with its timer", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const fakeSetTimeout = globalThis.setTimeout;
      const unrefs: ReturnType<typeof vi.fn>[] = [];
      // Wrap each handle's unref as it is created, before the caller can call it.
      const spy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
        fn: () => void,
        ms?: number,
      ) => {
        const handle = fakeSetTimeout(fn, ms) as unknown as { unref: () => unknown };
        const unref = vi.fn(handle.unref.bind(handle));
        handle.unref = unref;
        unrefs.push(unref);
        return handle;
      }) as typeof setTimeout);
      const watch = watchNotices();
      try {
        const held = heldCompiler();
        const waiting = buildRegistryFor(coldOptions("unref-wait"), held.compiler);
        expect(spy).toHaveBeenCalledWith(expect.any(Function), COLD_WAIT_NOTICE_MS);
        const noticeTimer = spy.mock.calls.findIndex(([, ms]) => ms === COLD_WAIT_NOTICE_MS);
        expect(unrefs[noticeTimer]).toHaveBeenCalledTimes(1);
        held.finish();
        await vi.runAllTimersAsync();
        await waiting;
      } finally {
        watch.restore();
        spy.mockRestore();
        vi.useRealTimers();
      }
    });

    it("prints it too while a wait joins a held background build", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const watch = watchNotices();
      try {
        const options = coldOptions("slow-join");
        const held = heldCompiler();
        startRegistryBuild(options, held.compiler);
        const waiting = buildRegistryFor(options, async () => ({ ok: false, error: "unused" }));
        await vi.advanceTimersByTimeAsync(COLD_WAIT_NOTICE_MS);
        expect(watch.notices()).toHaveLength(1);
        held.finish();
        await vi.runAllTimersAsync();
        await waiting;
        expect(watch.notices()).toHaveLength(1);
      } finally {
        watch.restore();
        vi.useRealTimers();
      }
    });

    it("prints nothing for a compile that ends before the threshold, and does not delay it", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const watch = watchNotices();
      try {
        const held = heldCompiler();
        const waiting = buildRegistryFor(coldOptions("fast-wait"), held.compiler);
        await vi.advanceTimersByTimeAsync(COLD_WAIT_NOTICE_MS - 1_000);
        held.finish();
        // Only the retry delays after a failed compile (150 ms in all) stand between
        // the compiler and the result: no wait for the threshold.
        await vi.advanceTimersByTimeAsync(150);
        expect(await waiting).toBeNull();
        await vi.advanceTimersByTimeAsync(COLD_WAIT_NOTICE_MS * 10);
        expect(watch.notices()).toHaveLength(0);
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        watch.restore();
        vi.useRealTimers();
      }
    });
  });

  describe("concurrent waits (#920)", () => {
    /** Publish a registry for `options`, as a compiler that succeeded does. */
    function publish(options: ReturnType<typeof coldOptions>) {
      const key = registryKey(options) as string;
      const registryDir = path.join(
        options.projectRoot,
        "node_modules",
        ".cache",
        "vitest-native",
        "registry",
      );
      fs.mkdirSync(registryDir, { recursive: true });
      const registryFile = path.join(registryDir, `rn-${options.platform}-${key}.cjs`);
      fs.writeFileSync(registryFile, "module.exports = {};\n");
      const manifestFile = path.join(options.projectRoot, "package.json");
      const stat = fs.statSync(manifestFile);
      fs.writeFileSync(
        `${registryFile}.json`,
        JSON.stringify({
          key,
          count: 1,
          size: fs.statSync(registryFile).size,
          manifest: [[manifestFile, stat.mtimeMs, stat.size]],
        }),
      );
      return registryFile;
    }

    it("shares one build between waits for the same registry", async () => {
      const options = coldOptions("joined-waits");
      const held = heldCompiler();
      const first = buildRegistryFor(options, held.compiler);
      const second = buildRegistryFor({ ...options }, held.compiler);
      await Promise.resolve();
      expect(held.calls).toHaveLength(1);
      const registryFile = publish(options);
      held.finish();
      const expected = { registry: registryFile, libraryRegistry: null };
      expect(await first).toEqual(expected);
      expect(await second).toEqual(expected);
      expect(held.calls).toHaveLength(1);
    });

    it("still builds separately for each platform", async () => {
      const ios = coldOptions("platform-waits");
      const android = { ...ios, platform: "android" };
      const held = heldCompiler();
      const waits = [
        buildRegistryFor(ios, held.compiler),
        buildRegistryFor(android, held.compiler),
      ];
      await Promise.resolve();
      expect(held.calls).toHaveLength(2);
      const files = [publish(ios), publish(android)];
      held.finish();
      expect(await Promise.all(waits)).toEqual(
        files.map((registry) => ({ registry, libraryRegistry: null })),
      );
    });

    it("fails every waiter of a failed shared build the same way, without a retry", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const options = coldOptions("failed-waits");
        // A reason of its own: each reason is reported once per process.
        const held = heldCompiler("shared wait failed (#920)");
        const waits = [
          buildRegistryFor(options, held.compiler),
          buildRegistryFor({ ...options }, held.compiler),
        ];
        await Promise.resolve();
        held.finish();
        expect(await Promise.all(waits)).toEqual([null, null]);
        expect(held.calls).toHaveLength(1);
        const reasons = warn.mock.calls.filter(([line]) =>
          String(line).includes("shared wait failed (#920)"),
        );
        expect(reasons).toHaveLength(1);
      } finally {
        warn.mockRestore();
      }
    });

    it("records a shared build whose compiler throws, so no waiter compiles again", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const options = coldOptions("thrown-waits");
        let fail = (_error: Error) => {};
        const throwing = vi.fn(
          () =>
            new Promise<never>((_resolve, reject) => {
              fail = reject;
            }),
        );
        const waits = [
          buildRegistryFor(options, throwing),
          buildRegistryFor({ ...options }, throwing),
        ];
        await Promise.resolve();
        fail(new Error("compiler threw (#920)"));
        expect(await Promise.all(waits)).toEqual([null, null]);
        expect(await buildRegistryFor(options, throwing)).toBeNull();
        expect(throwing).toHaveBeenCalledTimes(1);
      } finally {
        warn.mockRestore();
      }
    });

    /** A project whose library entry resolves, so the library registry can be missing. */
    function withLibrary(name: string) {
      const options = coldOptions(name);
      const library = path.join(options.projectRoot, "node_modules", `vn-${name}`);
      fs.mkdirSync(library);
      fs.writeFileSync(path.join(library, "package.json"), JSON.stringify({ name: `vn-${name}` }));
      fs.writeFileSync(path.join(library, "index.js"), "module.exports = 1;\n");
      return { options, libraryEntries: [`vn-${name}`] };
    }

    it("gives a wait for the same libraries the shared result, even without the library registry", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const { options, libraryEntries } = withLibrary("shared-library");
        const held = heldCompiler();
        const waits = [
          buildRegistryFor({ ...options, libraryEntries }, held.compiler),
          buildRegistryFor({ ...options, libraryEntries }, held.compiler),
        ];
        await Promise.resolve();
        // React Native's registry only: the library registry did not build.
        const registryFile = publish(options);
        held.finish();
        const expected = { registry: registryFile, libraryRegistry: null };
        expect(await Promise.all(waits)).toEqual([expected, expected]);
        expect(held.calls).toHaveLength(1);
      } finally {
        warn.mockRestore();
      }
    });

    it("compiles the libraries a joined wait did not build for", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const { options, libraryEntries } = withLibrary("other-library");
        const held = heldCompiler();
        const without = buildRegistryFor(options, held.compiler);
        const withLibraries = buildRegistryFor({ ...options, libraryEntries }, held.compiler);
        await Promise.resolve();
        expect(held.calls).toHaveLength(1);
        publish(options);
        held.finish();
        await without;
        // Joined, then compiled what the shared build left out.
        await vi.waitFor(() => expect(held.calls).toHaveLength(2));
        held.finish();
        await withLibraries;
      } finally {
        warn.mockRestore();
      }
    });

    it("prints the cold-wait notice once when waits join", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      _resetColdWaitNotice();
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const options = coldOptions("noticed-waits");
        const held = heldCompiler();
        const waits = [
          buildRegistryFor(options, held.compiler),
          buildRegistryFor({ ...options }, held.compiler),
        ];
        await vi.advanceTimersByTimeAsync(COLD_WAIT_NOTICE_MS * 2);
        const notices = () =>
          warn.mock.calls.filter(([line]) =>
            String(line).includes("building the precompiled module registry"),
          );
        expect(notices()).toHaveLength(1);
        publish(options);
        held.finish();
        await vi.runAllTimersAsync();
        await Promise.all(waits);
        expect(held.calls).toHaveLength(1);
        expect(notices()).toHaveLength(1);
      } finally {
        warn.mockRestore();
        vi.useRealTimers();
      }
    });
  });

  it("falls back at once for an entry whose compile already failed in this process", async () => {
    // #689: every later project or reload compiled again, each up to its timeout.
    const options = coldOptions("failed-once");
    const failing = vi.fn(async () => ({ ok: false, error: "compiler exceeded 120000ms" }));
    expect(await buildRegistryFor(options, failing)).toBeNull();
    expect(failing).toHaveBeenCalledTimes(1);
    const again = vi.fn(async () => ({ ok: true, registryFile: "unused" }));
    expect(await buildRegistryFor(options, again)).toBeNull();
    expect(startRegistryBuild(options, again)).toEqual({});
    expect(again).not.toHaveBeenCalled();
  });

  it("records a background failure too, so a later wait does not compile again", async () => {
    const options = coldOptions("failed-background");
    const held = heldCompiler();
    startRegistryBuild(options, held.compiler);
    held.finish();
    await settleRegistryBuilds(1000);
    const again = vi.fn(async () => ({ ok: true, registryFile: "unused" }));
    expect(await buildRegistryFor(options, again)).toBeNull();
    expect(again).not.toHaveBeenCalled();
  });

  it("returns at once on a miss, at the lowest priority, and shares one compiler per entry", async () => {
    const options = coldOptions("shared");
    const held = heldCompiler();
    const first = startRegistryBuild(options, held.compiler);
    const second = startRegistryBuild(options, held.compiler);
    expect(first.pending?.file).toMatch(/rn-ios-[0-9a-f]+\.cjs$/);
    expect(second.pending).toEqual(first.pending);
    expect(held.calls).toHaveLength(1);
    expect(held.calls[0].priority).toBe(19);
    await settleRegistryBuilds(0);
    expect(held.calls[0].signal?.aborted).toBe(true);
  });

  it("stops a running build at once when the closing run was cancelled", async () => {
    const held = heldCompiler();
    startRegistryBuild(coldOptions("ci"), held.compiler);
    const started = Date.now();
    await settleRegistryBuilds(60_000, { cancelled: true });
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(held.calls[0].signal?.aborted).toBe(true);
  });

  it("lets a build finish within the close budget, and stops one that outlasts it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const finishing = heldCompiler();
      startRegistryBuild(coldOptions("finishing"), finishing.compiler);
      setTimeout(finishing.finish, 50);
      await settleRegistryBuilds(60_000);
      expect(finishing.calls[0].signal?.aborted).toBe(false);

      const outlasting = heldCompiler();
      startRegistryBuild(coldOptions("outlasting"), outlasting.compiler);
      const started = Date.now();
      await settleRegistryBuilds(100);
      expect(Date.now() - started).toBeGreaterThanOrEqual(90);
      expect(outlasting.calls[0].signal?.aborted).toBe(true);
    } finally {
      warn.mockRestore();
    }
  });

  it("lets a waiting build join a background build of the same entry", async () => {
    const options = coldOptions("joined");
    const held = heldCompiler();
    startRegistryBuild(options, held.compiler);
    let compiles = 0;
    const waiting = buildRegistryFor(options, async () => {
      compiles++;
      return { ok: false, error: "compiled twice" };
    });
    // The background compiler publishes the entry, as the real one does.
    const key = registryKey(options) as string;
    const registryDir = path.join(
      options.projectRoot,
      "node_modules",
      ".cache",
      "vitest-native",
      "registry",
    );
    fs.mkdirSync(registryDir, { recursive: true });
    const registryFile = path.join(registryDir, `rn-ios-${key}.cjs`);
    fs.writeFileSync(registryFile, "module.exports = {};\n");
    const manifestFile = path.join(options.projectRoot, "package.json");
    const stat = fs.statSync(manifestFile);
    fs.writeFileSync(
      `${registryFile}.json`,
      JSON.stringify({
        key,
        count: 1,
        size: fs.statSync(registryFile).size,
        manifest: [[manifestFile, stat.mtimeMs, stat.size]],
      }),
    );
    held.finish();
    expect(await waiting).toEqual({ registry: registryFile, libraryRegistry: null });
    expect(compiles).toBe(0);
  });

  it("compiles after joining a background build that did not build this caller's library registry", async () => {
    const options = coldOptions("joined-library");
    const library = path.join(options.projectRoot, "node_modules", "vn-joined-library");
    fs.mkdirSync(library);
    fs.writeFileSync(
      path.join(library, "package.json"),
      JSON.stringify({ name: "vn-joined-library" }),
    );
    fs.writeFileSync(path.join(library, "index.js"), "module.exports = 1;\n");
    const held = heldCompiler();
    // Started for a project without library entries.
    startRegistryBuild(options, held.compiler);
    let compiles = 0;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const waiting = buildRegistryFor(
        { ...options, libraryEntries: ["vn-joined-library"] },
        async () => {
          compiles++;
          return { ok: false, error: "no compiler in this test" };
        },
      );
      const key = registryKey(options) as string;
      const registryDir = path.join(
        options.projectRoot,
        "node_modules",
        ".cache",
        "vitest-native",
        "registry",
      );
      fs.mkdirSync(registryDir, { recursive: true });
      const registryFile = path.join(registryDir, `rn-ios-${key}.cjs`);
      fs.writeFileSync(registryFile, "module.exports = {};\n");
      const manifestFile = path.join(options.projectRoot, "package.json");
      const stat = fs.statSync(manifestFile);
      fs.writeFileSync(
        `${registryFile}.json`,
        JSON.stringify({
          key,
          count: 1,
          size: fs.statSync(registryFile).size,
          manifest: [[manifestFile, stat.mtimeMs, stat.size]],
        }),
      );
      held.finish();
      expect(await waiting).toEqual({ registry: registryFile, libraryRegistry: null });
      expect(compiles).toBe(1);
    } finally {
      warn.mockRestore();
    }
  });

  it("returns a warm hit without compiling, and asks to wait when only the library registry is missing", () => {
    const options = coldOptions("warm-library");
    const key = registryKey(options) as string;
    const registryDir = path.join(
      options.projectRoot,
      "node_modules",
      ".cache",
      "vitest-native",
      "registry",
    );
    fs.mkdirSync(registryDir, { recursive: true });
    const registryFile = path.join(registryDir, `rn-ios-${key}.cjs`);
    fs.writeFileSync(registryFile, "module.exports = {};\n");
    const manifestFile = path.join(options.projectRoot, "package.json");
    const stat = fs.statSync(manifestFile);
    fs.writeFileSync(
      `${registryFile}.json`,
      JSON.stringify({
        key,
        count: 1,
        size: fs.statSync(registryFile).size,
        manifest: [[manifestFile, stat.mtimeMs, stat.size]],
      }),
    );
    const library = path.join(options.projectRoot, "node_modules", "vn-warm-library");
    fs.mkdirSync(library);
    fs.writeFileSync(
      path.join(library, "package.json"),
      JSON.stringify({ name: "vn-warm-library" }),
    );
    fs.writeFileSync(path.join(library, "index.js"), "module.exports = 1;\n");
    const held = heldCompiler();

    expect(startRegistryBuild(options, held.compiler)).toEqual({
      registry: registryFile,
      libraryRegistry: null,
    });
    // React Native's registry is warm and the library registry is not built: the caller
    // builds it before the run (buildRegistryFor), so nothing compiles in the background.
    expect(
      startRegistryBuild({ ...options, libraryEntries: ["vn-warm-library"] }, held.compiler),
    ).toEqual({ wait: true });
    expect(held.calls).toHaveLength(0);
  });

  it("recognises CI from CI or a provider's variable, unless CI=false", () => {
    expect(isCI({})).toBe(false);
    expect(isCI({ CI: "true" })).toBe(true);
    expect(isCI({ CI: "1" })).toBe(true);
    expect(isCI({ GITHUB_ACTIONS: "true" })).toBe(true);
    expect(isCI({ BUILDKITE: "true" })).toBe(true);
    // Generic build counters are not taken as CI.
    expect(isCI({ BUILD_NUMBER: "7", RUN_ID: "1" })).toBe(false);
    // CI=false turns it off, whatever else is set.
    expect(isCI({ CI: "false", GITHUB_ACTIONS: "true" })).toBe(false);
  });
});

describe("internal test seams", () => {
  // tests/support/registry-wait.setup.ts sets { wait: true } for this suite.
  const restore = () => _setRegistryBuildOptions({ wait: true });

  it("forces a wait only when a test asks", () => {
    try {
      _setRegistryBuildOptions({});
      expect(registryWaitForced()).toBe(false);
      _setRegistryBuildOptions({ wait: true });
      expect(registryWaitForced()).toBe(true);
    } finally {
      restore();
    }
  });

  it("hands the compiler its hold only when a test sets one", async () => {
    const root = fs.mkdtempSync(path.join(fixtureRoot, "hold-"));
    fs.mkdirSync(path.join(root, "node_modules"));
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "hold" }));
    const options = {
      projectRoot: root,
      platform: "ios",
      reactNativeVersion: "0.0.0",
      diagnostics: false,
    };
    const inputs: Record<string, unknown>[] = [];
    const record = async (_file: string, input: Record<string, unknown>) => {
      inputs.push(input);
      return { ok: false, error: "recorded" };
    };
    try {
      _setRegistryBuildOptions({});
      await buildRegistryFor(options, record);
      // The first compile failed, and a failed entry is not compiled again in this
      // process: clear that, as this test is about what the compiler is handed.
      _resetFailedRegistries();
      _setRegistryBuildOptions({ compilerDelayMs: 1234 });
      await buildRegistryFor(options, record);
    } finally {
      restore();
    }
    expect(inputs).toHaveLength(2);
    expect("testDelayMs" in inputs[0]).toBe(false);
    expect(inputs[1].testDelayMs).toBe(1234);
  });
});

describe("lowerPriority", () => {
  const refusal = (code: string) =>
    Object.assign(new Error(`uv_os_setpriority returned ${code}`), {
      code: "ERR_SYSTEM_ERROR",
      info: { code },
    });

  it("lowers the priority", () => {
    const set = vi.fn();
    expect(lowerPriority(42, 19, set)).toBe(true);
    expect(set).toHaveBeenCalledWith(42, 19);
  });

  it.each(["EACCES", "EPERM", "ESRCH", "ENOSYS"])(
    "leaves the default when refused (%s)",
    (code) => {
      expect(
        lowerPriority(42, 19, () => {
          throw refusal(code);
        }),
      ).toBe(false);
    },
  );

  it("throws any other error", () => {
    expect(() =>
      lowerPriority(42, 19, () => {
        throw refusal("EINVAL");
      }),
    ).toThrow(/EINVAL/);
    expect(() =>
      lowerPriority(42, 19, () => {
        throw new TypeError("bad pid");
      }),
    ).toThrow(TypeError);
  });
});

describe("the plugin on a cold cache", () => {
  // A project of its own, so its registry is cold: React Native and the toolchain the
  // compiler needs, linked from this package.
  const projectWithReactNative = () => {
    const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "vn-cold-plugin-"));
    const require = createRequire(path.join(process.cwd(), "package.json"));
    for (const name of ["react", "react-native", "@babel/core", "@react-native/babel-preset"]) {
      const link = path.join(root, "node_modules", ...name.split("/"));
      fs.mkdirSync(path.dirname(link), { recursive: true });
      fs.symlinkSync(
        path.dirname(require.resolve(`${name}/package.json`)),
        link,
        process.platform === "win32" ? "junction" : "dir",
      );
    }
    fs.writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({ name: "cold", private: true }),
    );
    return root;
  };
  const SERVE_ENV = { command: "serve", mode: "test" } as const;

  it("starts the build in the background only with registryBuild: 'background', and waits by default (#873)", async () => {
    const root = projectWithReactNative();
    try {
      vi.stubEnv("CI", "false");
      _setRegistryBuildOptions({});
      const background = contextOf(
        await runPluginConfig(
          reactNative({ engine: "native", registryBuild: "background" }) as any,
          { root },
          SERVE_ENV,
        ),
      );
      expect(background.registryPending).toBeDefined();
      expect(background.registry).toBeUndefined();
      await settleRegistryBuilds(0, { cancelled: true });
      // Waited: no build left pending. (Whether this suite's workers can use the result is
      // another matter: their react-native is the mock engine's virtual module, see
      // tests/support/registry-wait.setup.ts, so the build is checked by mode, not by its file.)
      const byDefault = contextOf(
        await runPluginConfig(reactNative({ engine: "native" }) as any, { root }, SERVE_ENV),
      );
      expect(byDefault.registryPending).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
      _setRegistryBuildOptions({ wait: true });
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);
});

/**
 * #542: the registry's key has one owner, the process that builds it. A parent that
 * resolves React Native differently from a fresh Node (a resolver patch, here the mock
 * engine's bridge in a worker that drives the plugin) used to look for the build under
 * its own key while the child wrote it under the child's: every run compiled and fell
 * back to per-file loading. The parent now reads the build where the child says it put
 * it, and the content stays under the key of the inputs it was built from.
 */
describe("a parent that resolves React Native differently from the child (#542)", () => {
  const registryUrl = new URL("../src/native/registry.mjs", import.meta.url).href;
  // The child's contract, without compiling React Native: compute its own location, build
  // there unless that entry exists (one line in the compile log per build), say where.
  const childCompiler = compiler(
    "own-key-child",
    `
    import fs from "node:fs";
    const { registryLocation, libraryRegistryLocation } = await import(${JSON.stringify(registryUrl)});
    const options = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
    const publish = ({ key, registryFile }) => {
      if (fs.existsSync(registryFile + ".json")) return registryFile;
      fs.mkdirSync(registryFile.slice(0, registryFile.lastIndexOf("/")), { recursive: true });
      fs.writeFileSync(registryFile, "module.exports = {};\\n");
      const manifestFile = options.projectRoot + "/package.json";
      const stat = fs.statSync(manifestFile);
      fs.writeFileSync(registryFile + ".json", JSON.stringify({ key, count: 1, size: fs.statSync(registryFile).size, manifest: [[manifestFile, stat.mtimeMs, stat.size]] }));
      fs.appendFileSync(process.env.VN_542_COMPILES, registryFile + "\\n");
      return registryFile;
    };
    const location = registryLocation(options);
    const registryFile = publish(location);
    const libraryLocation = (options.libraryEntries?.length ?? 0) > 0 ? libraryRegistryLocation(options) : null;
    const libraryRegistryFile = libraryLocation && publish(libraryLocation);
    fs.writeSync(3, JSON.stringify({ ok: true, registryFile, location, libraryRegistryFile, libraryLocation }));
    `,
  );
  const child = (_file: string, input: unknown, opts?: object) =>
    compileRegistryInChild(childCompiler, input, opts);

  function project() {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(fixtureRoot, "own-key-")));
    const write = (rel: string, text: string) => {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), text);
    };
    write("package.json", JSON.stringify({ name: "own-key" }));
    write(
      "node_modules/react-native/package.json",
      JSON.stringify({ name: "react-native", version: "0.88.0", main: "index.js" }),
    );
    write("node_modules/react-native/index.js", "module.exports = {};\n");
    write("node_modules/react-native/index2.js", "module.exports = {};\n");
    write(
      "node_modules/fake-lib/package.json",
      JSON.stringify({ name: "fake-lib", main: "index.js" }),
    );
    write("node_modules/fake-lib/index.js", "module.exports = {};\n");
    const compiles = path.join(root, "compiles.log");
    fs.writeFileSync(compiles, "");
    return {
      root,
      options: {
        projectRoot: root,
        platform: "ios",
        reactNativeVersion: "0.88.0",
        assetExts: [],
        diagnostics: false,
      },
      compiles: () => fs.readFileSync(compiles, "utf8").split("\n").filter(Boolean),
      env: { VN_542_COMPILES: compiles },
      moveReactNative: () =>
        write(
          "node_modules/react-native/package.json",
          JSON.stringify({ name: "react-native", version: "0.88.0", main: "index2.js" }),
        ),
    };
  }

  // What the mock engine's bridge does to Node's resolver in the process that runs it.
  async function patched<T>(body: () => Promise<T>): Promise<T> {
    const M = Module as unknown as { _resolveFilename: (...args: unknown[]) => string };
    const original = M._resolveFilename;
    M._resolveFilename = function (request: unknown, ...rest: unknown[]) {
      if (request === "react-native" || String(request).startsWith("react-native/")) {
        return "\0vitest-native:react-native";
      }
      return original.call(this, request, ...rest);
    };
    try {
      return await body();
    } finally {
      M._resolveFilename = original;
    }
  }

  // This file runs under the mock engine, whose bridge is that patch: a parent that
  // resolves as a fresh Node does runs with the bridge taken out.
  async function unpatched<T>(body: () => Promise<T>): Promise<T> {
    uninstallCjsBridge();
    try {
      return await body();
    } finally {
      installCjsBridge(
        (globalThis as { __vitest_native_mock?: Record<string, unknown> }).__vitest_native_mock ??
          {},
      );
    }
  }

  const warnings = () => vi.spyOn(console, "warn").mockImplementation(() => {});

  it("gives a patched parent the registry the child built, and does not compile it again", async () => {
    const p = project();
    vi.stubEnv("VN_542_COMPILES", p.env.VN_542_COMPILES);
    const warn = warnings();
    let spawns = 0;
    const counted = (file: string, input: unknown, opts?: object) => {
      spawns++;
      return child(file, input, opts);
    };
    try {
      const first = await patched(() => buildRegistryFor(p.options, counted));
      expect(first?.registry, "a usable registry").toBeTruthy();
      expect(fs.existsSync(first!.registry)).toBe(true);
      expect(p.compiles()).toEqual([first!.registry]);
      // Each later lookup misses here again, so one child runs. It recomputes the key from
      // the files it would build from, which only it can see, and finds its entry built.
      const again = await patched(() => buildRegistryFor(p.options, counted));
      expect(again?.registry).toBe(first!.registry);
      expect(spawns).toBe(2);
      expect(p.compiles()).toHaveLength(1);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
      vi.unstubAllEnvs();
      _resetFailedRegistries();
    }
  }, 60_000);

  it("reads the child's location for the platform it builds (android)", async () => {
    const p = project();
    vi.stubEnv("VN_542_COMPILES", p.env.VN_542_COMPILES);
    const warn = warnings();
    try {
      const built = await patched(() =>
        buildRegistryFor({ ...p.options, platform: "android" }, child),
      );
      expect(built?.registry, "a usable registry").toBeTruthy();
      expect(path.basename(built!.registry)).toMatch(/^rn-android-[0-9a-f]+\.cjs$/);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
      vi.unstubAllEnvs();
      _resetFailedRegistries();
    }
  }, 60_000);

  it("builds again when React Native resolves to another file under the patch", async () => {
    const p = project();
    vi.stubEnv("VN_542_COMPILES", p.env.VN_542_COMPILES);
    try {
      const before = await patched(() => buildRegistryFor(p.options, child));
      p.moveReactNative();
      const after = await patched(() => buildRegistryFor(p.options, child));
      // The patched parent's key inputs did not move; the child's did, so it built anew
      // rather than the parent being served what was built from the old file.
      expect(after?.registry).toBeTruthy();
      expect(after!.registry).not.toBe(before!.registry);
      expect(p.compiles()).toEqual([before!.registry, after!.registry]);
    } finally {
      vi.unstubAllEnvs();
      _resetFailedRegistries();
    }
  }, 60_000);

  it("does the same with the real compiler: reuses its own entry, and rebuilds when React Native moves", async () => {
    const p = project();
    const warn = warnings();
    try {
      const first = await patched(() => buildRegistryFor(p.options));
      expect(first?.registry, "a usable registry").toBeTruthy();
      const builtAt = fs.statSync(`${first!.registry}.json`).mtimeMs;
      const second = await patched(() => buildRegistryFor(p.options));
      expect(second?.registry).toBe(first!.registry);
      expect(fs.statSync(`${first!.registry}.json`).mtimeMs, "compiled again").toBe(builtAt);
      p.moveReactNative();
      const third = await patched(() => buildRegistryFor(p.options));
      expect(third?.registry).toBeTruthy();
      expect(third!.registry).not.toBe(first!.registry);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
      _resetFailedRegistries();
    }
  }, 120_000);

  it("reads a returned location only inside its registry directory, under the expected name", async () => {
    const p = project();
    vi.stubEnv("VN_542_COMPILES", p.env.VN_542_COMPILES);
    const warn = warnings();
    try {
      const built = await patched(() => buildRegistryFor(p.options, child));
      const outside = path.join(p.root, "elsewhere.cjs");
      fs.copyFileSync(built!.registry, outside);
      fs.copyFileSync(`${built!.registry}.json`, `${outside}.json`);
      const key = path.basename(built!.registry).replace(/^rn-ios-|\.cjs$/g, "");
      _resetFailedRegistries();
      const misled = await patched(() =>
        buildRegistryFor(p.options, async () => ({
          ok: true,
          registryFile: outside,
          location: { key, registryFile: outside, metaFile: `${outside}.json` },
        })),
      );
      expect(misled).toBeNull();
    } finally {
      warn.mockRestore();
      vi.unstubAllEnvs();
      _resetFailedRegistries();
    }
  }, 60_000);

  it("leaves an unpatched parent's warm run spawn-free", async () => {
    const p = project();
    vi.stubEnv("VN_542_COMPILES", p.env.VN_542_COMPILES);
    try {
      const built = await unpatched(() => buildRegistryFor(p.options, child));
      let spawned = 0;
      const warm = await unpatched(() =>
        buildRegistryFor(p.options, async () => {
          spawned++;
          throw new Error("a warm unpatched run launched the compiler");
        }),
      );
      expect(warm?.registry).toBe(built!.registry);
      expect(spawned).toBe(0);
      expect(p.compiles()).toHaveLength(1);
    } finally {
      vi.unstubAllEnvs();
      _resetFailedRegistries();
    }
  }, 60_000);

  it("gives a patched parent the library registry the child built", async () => {
    const p = project();
    vi.stubEnv("VN_542_COMPILES", p.env.VN_542_COMPILES);
    const options = { ...p.options, libraryEntries: ["fake-lib"] };
    try {
      const first = await patched(() => buildRegistryFor(options, child));
      expect(first?.libraryRegistry, "a usable library registry").toBeTruthy();
      expect(p.compiles()).toEqual([first!.registry, first!.libraryRegistry]);
      const second = await patched(() => buildRegistryFor(options, child));
      expect(second).toEqual(first);
      expect(p.compiles()).toHaveLength(2);
    } finally {
      vi.unstubAllEnvs();
      _resetFailedRegistries();
    }
  }, 60_000);

  it("hands a patched parent's background build the child's registry", async () => {
    const p = project();
    vi.stubEnv("VN_542_COMPILES", p.env.VN_542_COMPILES);
    try {
      const started = await patched(async () => startRegistryBuild(p.options, child));
      expect(started.pending).toBeTruthy();
      await settleRegistryBuilds(30_000);
      expect(p.compiles()).toHaveLength(1);
      // What the workers load: the hand-off names the child's build.
      expect(activeRegistry({ platform: "ios", registryPending: started.pending! } as never)).toBe(
        p.compiles()[0],
      );
      const again = await patched(() => buildRegistryFor(p.options, child));
      expect(again?.registry).toBe(p.compiles()[0]);
      expect(p.compiles()).toHaveLength(1);
    } finally {
      vi.unstubAllEnvs();
      _resetFailedRegistries();
    }
  }, 60_000);

  it("never uses a hand-off path another run with this pid can have used", async () => {
    // No hand-off is written when the child builds under this process's own key, so a
    // stale one left there would be what the workers read.
    const p = project();
    vi.stubEnv("VN_542_COMPILES", p.env.VN_542_COMPILES);
    const planted: string[] = [];
    try {
      // This process's location as startRegistryBuild computes it: under the same resolver.
      const started = await unpatched(async () => {
        const { registryFile } = registryLocation(p.options);
        fs.mkdirSync(path.dirname(registryFile), { recursive: true });
        const stale = JSON.stringify({
          registry: path.join(path.dirname(registryFile), "rn-ios-0123abcd.cjs"),
        });
        for (let n = 1; n <= 200; n++) {
          const file = `${registryFile}.run-${process.pid}-${n}.json`;
          fs.writeFileSync(file, stale);
          planted.push(file);
        }
        return startRegistryBuild(p.options, child);
      });
      expect(planted).not.toContain(started.pending!.handoff);
      expect(fs.existsSync(started.pending!.handoff!)).toBe(false);
      await settleRegistryBuilds(30_000);
      expect(fs.existsSync(started.pending!.handoff!)).toBe(false);
    } finally {
      for (const file of planted) fs.rmSync(file, { force: true });
      vi.unstubAllEnvs();
      _resetFailedRegistries();
    }
  }, 60_000);
});
