/**
 * A library lists a React Native package only in `peerDependencies`, and only its tests or
 * setup files import it (#998). Detection runs in config(), before Vitest has resolved which
 * files are tests, so the peer was not detected and Vite evaluated it mid-test. The plugin
 * now reads the project's test and setup files in configureVitest, where Vitest has resolved
 * them, and a peer they import ends in exactly the state a devDependency of the same peer
 * gives. These tests drive the plugin's own hooks on the museum exhibit's fixture, so every
 * piece of that state can be compared: the worker context, the ownership policy, Vite's
 * `server.deps` and the transform cache key.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CONTEXT_ENV, projectContext } from "../src/context.mjs";
import { testFileImports } from "../src/native/ecosystem.js";
import { babelParser } from "../src/native/plain-javascript.js";
import { reactNative } from "../src/plugin.js";
import { runPluginConfig } from "./plugin-config.js";

// @ts-expect-error — runtime .mjs, no types
const { materialise, packageRoot, museumRoot } =
  await import("../validation/bug-museum/lib/materialise.mjs");

const EXHIBIT = { id: "own-expo-peer-test-only", links: {} };
// The exhibit's control: expo listed as a devDependency, which config() already detects.
const DEV_DEPENDENCY: object[] = JSON.parse(
  fs.readFileSync(path.join(museumRoot, "exhibits.json"), "utf8"),
).exhibits.find((e: { id: string }) => e.id === EXHIBIT.id).control.edits;

const work = fs.mkdtempSync(path.join(os.tmpdir(), "vn-test-only-peer-"));
let noRegistry: string | undefined;
beforeAll(() => {
  // The precompiled React Native registry is not what this is about.
  noRegistry = process.env.VITEST_NATIVE_NO_REGISTRY;
  process.env.VITEST_NATIVE_NO_REGISTRY = "1";
});
afterAll(() => {
  if (noRegistry === undefined) delete process.env.VITEST_NATIVE_NO_REGISTRY;
  else process.env.VITEST_NATIVE_NO_REGISTRY = noRegistry;
  fs.rmSync(work, { recursive: true, force: true });
});

type Plugin = {
  configureVitest: (ctx: unknown) => unknown;
  api: { nativeOwnership: () => { manifest: () => unknown } | null };
};

/**
 * The exhibit, materialised in one directory every time (so paths match between runs), with
 * `edits` applied and `files` written, run through config() and configureVitest. The
 * project stands in for Vitest's resolved one: its `server.deps` arrays are the ones
 * config() returned, as Vitest's resolved config holds them, and globTestFiles returns the
 * root's test files, as the exhibit's include matches them.
 */
async function run({
  edits = [],
  files = {},
  setupFiles = [],
}: { edits?: object[]; files?: Record<string, string>; setupFiles?: string[] } = {}) {
  const root = materialise(EXHIBIT, { work, build: packageRoot, edits });
  for (const [rel, text] of Object.entries(files)) {
    if (rel === "test-only.test.ts" || text === "")
      fs.rmSync(path.join(root, rel), { force: true });
    if (text !== "") {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), text);
    }
  }
  const plugin = reactNative({ engine: "native", hotRuntime: false }) as never as Plugin;
  const setup = setupFiles.map((file) => path.join(root, file));
  const userConfig = { root, test: { include: ["*.test.{ts,tsx}"], setupFiles: setup } };
  const resolved = await runPluginConfig(plugin as never, userConfig);
  const deps = resolved.test.server.deps as { inline: unknown; external: unknown[] };
  const configured = {
    external: [...deps.external],
    policy: plugin.api.nativeOwnership()?.manifest(),
    context: projectContext(resolved.test.env[CONTEXT_ENV]),
  };
  const testFiles = fs
    .readdirSync(root)
    .filter((file) => /\.test\.tsx?$/.test(file))
    .map((file) => path.join(root, file));
  const globTestFiles = vi.fn(async () => ({ testFiles, typecheckTestFiles: [] }));
  const project = {
    config: {
      root,
      // Vitest's merge: config() places its own setup file in the project's list when
      // the project has one, and returns it alone otherwise.
      setupFiles: [...(resolved.test.setupFiles as string[]), ...userConfig.test.setupFiles],
      env: { ...resolved.test.env } as Record<string, string>,
      server: { deps },
    },
    globTestFiles,
  };
  const keys: (() => string)[] = [];
  await plugin.configureVitest({
    vitest: { config: {} },
    project,
    defineCacheKeyGenerator: (g: () => string) => keys.push(g),
  });
  return {
    root,
    globTestFiles,
    configured,
    deps,
    state: {
      context: projectContext(project.config.env[CONTEXT_ENV]),
      policy: plugin.api.nativeOwnership()?.manifest(),
      inline: deps.inline,
      external: [...deps.external],
    },
    // Not in `state`: the key also covers the project's manifest (its dependency
    // fingerprint), which a devDependency changes.
    cacheKey: keys[0]?.(),
  };
}

const nodeOwned = (state: { context: unknown }) =>
  ((state.context as { ownership?: { nodeTransformPackages?: string[] } }).ownership
    ?.nodeTransformPackages ?? []) as string[];

describe("a peer that only a library's tests import (#998)", () => {
  it("ends in exactly the state a devDependency of the same peer gives", async () => {
    const peerOnly = await run();
    const devDependency = await run({ edits: DEV_DEPENDENCY });
    // Not vacuous: config() alone did not detect it, and both runs do in the end.
    expect(nodeOwned(peerOnly.configured)).not.toContain("expo");
    expect(nodeOwned(devDependency.configured)).toContain("expo");
    expect(nodeOwned(peerOnly.state)).toContain("expo");
    expect(peerOnly.state).toEqual(devDependency.state);
    // Applied to the array Vitest's resolved config holds, not a copy of it.
    expect(peerOnly.configured.external).not.toEqual(peerOnly.state.external);
    expect(peerOnly.deps.external).toEqual(devDependency.state.external);
  });

  it("treats react-native itself as the test-only peer as a devDependency of it", async () => {
    // A library with react-native only as a peer, which only its tests import.
    const files = {
      "test-only.test.ts":
        'import { test } from "vitest";\nimport { Platform } from "react-native";\ntest("runs", () => Platform);\n',
    };
    const peerOnly = [
      {
        file: "package.json",
        find: '"dependencies": {\n    "react-native": "*"\n  },\n  ',
        replace: "",
      },
      { file: "package.json", find: '"expo": "*",\n    ', replace: "" },
    ];
    const devDependency = [
      { file: "package.json", find: '"dependencies": {', replace: '"devDependencies": {' },
      { file: "package.json", find: '"expo": "*",\n    ', replace: "" },
    ];
    const peer = await run({ files, edits: peerOnly });
    const dev = await run({ files, edits: devDependency });
    expect(peer.state).toEqual(dev.state);
  });

  it("treats react-native as a peer the tests reach through gesture-handler as a devDependency of it", async () => {
    const files = {
      "test-only.test.ts":
        'import { test } from "vitest";\nimport { GestureHandlerRootView } from "react-native-gesture-handler";\ntest("runs", () => GestureHandlerRootView);\n',
    };
    const gestureHandler =
      '"devDependencies": {\n    "react-native-gesture-handler": "*"\n  },\n  ';
    const peerOnly = [
      {
        file: "package.json",
        find: '"dependencies": {\n    "react-native": "*"\n  },\n  ',
        replace: gestureHandler,
      },
      { file: "package.json", find: '"expo": "*",\n    ', replace: "" },
    ];
    const devDependency = [
      {
        file: "package.json",
        find: '"dependencies": {\n    "react-native": "*"\n  },\n  ',
        replace: gestureHandler.replace(
          '"react-native-gesture-handler": "*"',
          '"react-native": "*",\n    "react-native-gesture-handler": "*"',
        ),
      },
      { file: "package.json", find: '"expo": "*",\n    ', replace: "" },
    ];
    const peer = await run({ files, edits: peerOnly });
    const dev = await run({ files, edits: devDependency });
    expect(nodeOwned(dev.state)).toContain("react-native-gesture-handler");
    expect(peer.state).toEqual(dev.state);
  });

  it("treats peers the tests reach only through a peer gesture-handler as devDependencies", async () => {
    const files = {
      "test-only.test.ts":
        'import { test } from "vitest";\nimport { GestureHandlerRootView } from "react-native-gesture-handler";\ntest("runs", () => GestureHandlerRootView);\n',
    };
    const peers = '"react-native-gesture-handler": "*",\n    "react-native": "*"';
    const peerOnly = [
      {
        file: "package.json",
        find: '"dependencies": {\n    "react-native": "*"\n  },\n  ',
        replace: "",
      },
      { file: "package.json", find: '"expo": "*",\n    "react-native": "*"', replace: peers },
    ];
    const devDependency = [
      {
        file: "package.json",
        find: '"dependencies": {\n    "react-native": "*"\n  }',
        replace: `"devDependencies": {\n    ${peers}\n  }`,
      },
      { file: "package.json", find: '"expo": "*",\n    "react-native": "*"', replace: peers },
    ];
    const peer = await run({ files, edits: peerOnly });
    const dev = await run({ files, edits: devDependency });
    expect(nodeOwned(dev.state)).toContain("react-native-gesture-handler");
    expect(peer.state).toEqual(dev.state);
  });

  it("keys the transform cache by the ownership the test files add", async () => {
    // The same fixture apart from the test file, which the key does not cover: the
    // key differs only through the ownership the test's import adds.
    const imports = await run();
    const mocksOnly = await run({
      files: {
        "test-only.test.ts":
          'import { vi, test } from "vitest";\nvi.mock("expo");\ntest("runs", () => {});\n',
      },
    });
    expect(imports.cacheKey).toMatch(/^[0-9a-f]{40}$/);
    expect(mocksOnly.cacheKey).toMatch(/^[0-9a-f]{40}$/);
    expect(imports.cacheKey).not.toBe(mocksOnly.cacheKey);
  });

  it("counts a peer a setup file imports", async () => {
    const files = {
      "test-only.test.ts": 'import { test } from "vitest";\ntest("runs", () => {});\n',
      "setup.ts": 'import "expo";\n',
    };
    const peerOnly = await run({ files, setupFiles: ["setup.ts"] });
    const devDependency = await run({ files, setupFiles: ["setup.ts"], edits: DEV_DEPENDENCY });
    expect(nodeOwned(peerOnly.state)).toContain("expo");
    expect(peerOnly.state).toEqual(devDependency.state);
  });

  it("reads a helper a test imports as source: a top-level import counts, one in a function does not", async () => {
    const test =
      'import { test } from "vitest";\nimport { load } from "./helpers/expo";\ntest("runs", () => load);\n';
    const topLevel = await run({
      files: {
        "test-only.test.ts": test,
        "helpers/expo.ts": 'import "expo";\nexport const load = 1;\n',
      },
    });
    expect(nodeOwned(topLevel.state)).toContain("expo");
    const inFunction = await run({
      files: {
        "test-only.test.ts": test,
        "helpers/expo.ts": 'export const load = () => import("expo");\n',
      },
    });
    expect(nodeOwned(inFunction.state)).not.toContain("expo");
  });

  it.each([
    [
      "a top-level import",
      'import "expo";\nimport { test } from "vitest";\ntest("runs", () => {});\n',
    ],
    [
      "a require in a test",
      'import { test } from "vitest";\ntest("runs", () => require("expo"));\n',
    ],
    [
      "vi.importActual in a test",
      'import { test, vi } from "vitest";\ntest("runs", () => vi.importActual("expo"));\n',
    ],
  ])("counts %s in a test file", async (_what, text) => {
    const { state } = await run({ files: { "test-only.test.ts": text } });
    expect(nodeOwned(state)).toContain("expo");
  });

  it.each([
    ["a config plugin", "app.plugin.js", 'module.exports = require("expo/config-plugins");\n'],
    ["metro.config.js", "metro.config.js", 'module.exports = require("expo/metro-config");\n'],
    [
      "vi.mock alone",
      "test-only.test.ts",
      'import { vi, test } from "vitest";\nvi.mock("expo");\ntest("runs", () => {});\n',
    ],
    [
      "a type-only import",
      "test-only.test.ts",
      'import type { Thing } from "expo";\nimport { test } from "vitest";\ntest("runs", () => undefined as Thing | undefined);\n',
    ],
  ])("does not detect a peer imported only by %s", async (_what, file, text) => {
    const files: Record<string, string> = { [file]: text };
    if (file !== "test-only.test.ts")
      files["test-only.test.ts"] = 'import { test } from "vitest";\ntest("runs", () => {});\n';
    const { state, configured } = await run({ files });
    expect(nodeOwned(state)).not.toContain("expo");
    expect(state.external).toEqual(configured.external);
    expect(state.policy).toEqual(configured.policy);
  });

  it("reads no test file when no peer is a candidate", async () => {
    const read = vi.spyOn(fs, "readFileSync");
    try {
      const { globTestFiles, root } = await run({ edits: DEV_DEPENDENCY });
      expect(globTestFiles).not.toHaveBeenCalled();
      const testReads = read.mock.calls.filter(
        ([file]) => typeof file === "string" && file.startsWith(root) && file.endsWith(".test.ts"),
      );
      expect(testReads).toEqual([]);
    } finally {
      read.mockRestore();
    }
  });
});

describe("the test files' import scan", () => {
  const files = (count: number) => {
    const dir = fs.mkdtempSync(path.join(work, "scan-"));
    return Array.from({ length: count }, (_, i) => {
      const file = path.join(dir, `t${i}.test.ts`);
      fs.writeFileSync(file, `import "peer-${i}";\n`);
      return file;
    });
  };

  it("reads every file under its limit", () => {
    const scan = testFileImports(files(3), babelParser(process.cwd()), 3);
    expect(scan).toEqual({ names: new Set(["peer-0", "peer-1", "peer-2"]), truncated: false });
  });

  it("stops at its limit, test files first, and says so", () => {
    const scan = testFileImports(files(3), babelParser(process.cwd()), 2);
    expect(scan).toEqual({ names: new Set(["peer-0", "peer-1"]), truncated: true });
  });
});
