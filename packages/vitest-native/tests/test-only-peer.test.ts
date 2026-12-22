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
import {
  detectEcosystemPackages,
  testFileImports,
  workspaceRootOf,
} from "../src/native/ecosystem.js";
import { babelParser } from "../src/native/plain-javascript.js";
import { reactNative } from "../src/plugin.js";
import { runPluginConfig } from "./plugin-config.js";

// @ts-expect-error — runtime .mjs, no types
const { nodeSource } = await import("../src/native/coverage-v8.mjs");
// @ts-expect-error — runtime .mjs, no types
const { materialise, packageRoot, museumRoot } =
  await import("../validation/bug-museum/lib/materialise.mjs");

const EXHIBIT = { id: "own-expo-peer-test-only", links: {} };
// The exhibit's control: expo listed as a devDependency, which config() already detects.
const DEV_DEPENDENCY: object[] = JSON.parse(
  fs.readFileSync(path.join(museumRoot, "exhibits.json"), "utf8"),
).exhibits.find((e: { id: string }) => e.id === EXHIBIT.id).control.edits;

// Every test writes projects to disk and reads them back. None measures time, and on a
// Windows runner any one of them can now and then take more than the default 5 s.
vi.setConfig({ testTimeout: 30_000 });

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

type Policy = { manifest: () => unknown; decideFile: (file: string) => { owner: string } };
type Plugin = {
  name: string;
  configureVitest: (ctx: unknown) => unknown;
  transform: (this: unknown, code: string, id: string) => unknown;
  api: {
    nativeOwnership: (config: unknown) => Policy | null;
    nodeCoverageTarget: (file: string, config: unknown) => object | null;
  };
};

type Prepared = Awaited<ReturnType<typeof prepare>>;

/**
 * config() for the project at `root`. The project stands in for Vitest's resolved one: its
 * `server.deps` arrays are the ones config() returned, as Vitest's resolved config holds
 * them, and globTestFiles returns the root's test files, as the fixtures' include matches.
 */
async function prepare(
  plugin: Plugin,
  root: string,
  setupFiles: string[] = [],
  only?: (file: string) => boolean,
) {
  const setup = setupFiles.map((file) => path.join(root, file));
  const userConfig = { root, test: { include: ["*.test.{ts,tsx}"], setupFiles: setup } };
  const resolved = await runPluginConfig(plugin as never, userConfig);
  // The project's resolved Vite config, as far as the plugin reads it: config()'s result,
  // which carries the project's ownership, and the plugin list jest-compat and coverage
  // search.
  const viteConfig = { ...resolved, root, plugins: [plugin] };
  const deps = resolved.test.server.deps as { inline: unknown; external: unknown[] };
  const configured = {
    external: [...deps.external],
    policy: plugin.api.nativeOwnership(viteConfig)?.manifest(),
    context: projectContext(resolved.test.env[CONTEXT_ENV]),
  };
  const testFiles = fs
    .readdirSync(root)
    .filter((file) => /\.test\.tsx?$/.test(file) && (only?.(file) ?? true))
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
    vite: { config: viteConfig },
    globTestFiles,
  };
  return { root, deps, configured, project, globTestFiles, viteConfig };
}

/** configureVitest for a prepared project, and the state it leaves. */
async function finish(
  plugin: Plugin,
  { root, deps, configured, project, globTestFiles, viteConfig }: Prepared,
) {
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
      policy: plugin.api.nativeOwnership(viteConfig)?.manifest(),
      inline: deps.inline,
      external: [...deps.external],
    },
    // Not in `state`: the key also covers the project's manifest (its dependency
    // fingerprint), which a devDependency changes.
    cacheKey: keys[0]?.(),
    viteConfig,
  };
}

const newPlugin = () => reactNative({ engine: "native", hotRuntime: false }) as never as Plugin;

/**
 * A fixture materialised in one directory every time (so paths match between runs), with
 * `edits` applied and `files` written: the museum exhibit, or the files of `from`.
 */
function fixture({
  edits = [],
  files = {},
  id = EXHIBIT.id,
  from,
  at = work,
}: {
  edits?: object[];
  files?: Record<string, string>;
  id?: string;
  from?: string;
  at?: string;
} = {}) {
  const root = materialise({ id, links: {} }, { work: at, build: packageRoot, edits, from });
  for (const [rel, text] of Object.entries(files)) {
    if (rel === "test-only.test.ts" || text === "")
      fs.rmSync(path.join(root, rel), { force: true });
    if (text !== "") {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), text);
    }
  }
  return root;
}

/** One project, through config() and configureVitest. */
async function run(options: Parameters<typeof fixture>[0] & { setupFiles?: string[] } = {}) {
  const plugin = newPlugin();
  return finish(plugin, await prepare(plugin, fixture(options), options.setupFiles));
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

  it("counts a peer a monorepo's shared test helper imports, above the package", async () => {
    // The package is a member of a workspace whose shared helpers sit beside it.
    const at = fs.mkdtempSync(path.join(work, "monorepo-"));
    fs.writeFileSync(
      path.join(at, "package.json"),
      `${JSON.stringify({ private: true, workspaces: [EXHIBIT.id] })}\n`,
    );
    fs.mkdirSync(path.join(at, "test-utils"));
    fs.writeFileSync(path.join(at, "test-utils", "expo.ts"), 'import "expo";\n');
    const files = {
      "test-only.test.ts":
        'import { test } from "vitest";\nimport "../test-utils/expo";\ntest("runs", () => {});\n',
    };
    const { state } = await run({ at, files });
    expect(nodeOwned(state)).toContain("expo");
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
    // Globals mode: the file imports nothing at all.
    ["jest.requireActual alone", 'test("runs", () => jest.requireActual("expo"));\n'],
    ["jest.requireMock alone", 'test("runs", () => jest.requireMock("expo"));\n'],
    ["vi.importMock alone", 'test("runs", () => vi.importMock("expo"));\n'],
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

/**
 * #1001's shape: a library that lists react-native only as a peer and declares nothing
 * else. Its tests import react-native-gesture-handler and FlashList (installed, never
 * react-native itself), and a CommonJS library in node_modules requires each of them.
 */
function library1001(
  tests?: Record<string, string>,
  vendor: Record<string, [object, string]> = {},
): string {
  const src = path.join(work, "src-1001");
  fs.rmSync(src, { recursive: true, force: true });
  const write = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(src, rel)), { recursive: true });
    fs.writeFileSync(path.join(src, rel), text);
  };
  write(
    "package.json",
    `${JSON.stringify({ name: "lib1001", version: "1.0.0", private: true, type: "module", peerDependencies: { "react-native": "*" } }, null, 2)}\n`,
  );
  for (const [name, code] of [
    [
      "req-lib-gh",
      'const gh = require("react-native-gesture-handler");\nexports.root = gh.GestureHandlerRootView;\nexports.state = gh.State;\n',
    ],
    ["req-lib-fl", 'exports.value = require("@shopify/flash-list").FlashList;\n'],
  ]) {
    write(`vendor/${name}/index.js`, code);
    write(
      `vendor/${name}/package.json`,
      `${JSON.stringify({ name, version: "1.0.0", main: "index.js", peerDependencies: { "react-native": "*" } })}\n`,
    );
  }
  for (const [name, [manifest, code]] of Object.entries(vendor)) {
    write(`vendor/${name}/index.js`, code);
    write(
      `vendor/${name}/package.json`,
      `${JSON.stringify({ name, version: "1.0.0", main: "index.js", ...manifest })}\n`,
    );
  }
  if (tests) {
    for (const [file, text] of Object.entries(tests)) write(file, text);
    return src;
  }
  write(
    "gh.test.tsx",
    'import { expect, it } from "vitest";\nimport { GestureHandlerRootView, State } from "react-native-gesture-handler";\nimport { root, state } from "req-lib-gh";\nit("one GestureHandlerRootView", () => expect(root).toBe(GestureHandlerRootView));\nit("one State", () => expect(state).toBe(State));\n',
  );
  write(
    "fl.test.tsx",
    'import { expect, it } from "vitest";\nimport { FlashList } from "@shopify/flash-list";\nimport { value } from "req-lib-fl";\nit("one FlashList", () => expect(value).toBe(FlashList));\n',
  );
  return src;
}

describe("react-native as a peer the tests load only through other packages (#1001)", () => {
  const devDependency = [
    {
      file: "package.json",
      find: '"peerDependencies": {',
      replace: '"devDependencies": {\n    "react-native": "*"\n  },\n  "peerDependencies": {',
    },
  ];

  it("ends in exactly the state a devDependency of react-native gives", async () => {
    const from = library1001();
    const peerOnly = await run({ id: "lib1001", from });
    const declared = await run({ id: "lib1001", from, edits: devDependency });
    // Not vacuous: config() alone detected nothing, and both end with gesture-handler,
    // FlashList and the CommonJS libraries Node's.
    expect(nodeOwned(peerOnly.configured)).toEqual([]);
    for (const name of [
      "react-native-gesture-handler",
      "@shopify/flash-list",
      "req-lib-gh",
      "req-lib-fl",
    ]) {
      expect(nodeOwned(declared.state)).toContain(name);
    }
    expect(peerOnly.state).toEqual(declared.state);
  });

  // Packages a test imports that list a peer without loading it: detection's own edges
  // decide, so neither makes the peer the run's.
  it("does not count react-native as loaded through a package that only lists it as an optional peer", async () => {
    // react-i18next's shape: react-native an optional peer its runtime never imports.
    const from = library1001(
      {
        "i18n.test.tsx":
          'import { expect, it } from "vitest";\nimport { t } from "i18n-like";\nit("t", () => expect(t("k")).toBe("k"));\n',
      },
      {
        "i18n-like": [
          {
            peerDependencies: { react: "*", "react-native": "*" },
            peerDependenciesMeta: { "react-native": { optional: true } },
          },
          "exports.t = (key) => key;\n",
        ],
      },
    );
    const { state, configured, globTestFiles } = await run({ id: "lib1001", from });
    expect(globTestFiles).toHaveBeenCalled();
    expect(nodeOwned(state)).toEqual([]);
    expect(state.external).toEqual(configured.external);
    expect(state.policy).toEqual(configured.policy);
    expect(state.context).toEqual(configured.context);
  });

  it("does not follow a required peer that a package's runtime files never import", async () => {
    // lib-x lists req-gh2 as a required peer and never imports it; req-gh2 requires
    // gesture-handler, which imports react-native. Nothing the tests run loads any of them.
    const from = library1001(
      {
        "x.test.tsx":
          'import { expect, it } from "vitest";\nimport { x } from "lib-x";\nit("x", () => expect(x).toBe(1));\n',
      },
      {
        "lib-x": [{ peerDependencies: { "req-gh2": "*" } }, "exports.x = 1;\n"],
        "req-gh2": [
          {
            dependencies: { "react-native-gesture-handler": "*" },
            peerDependencies: { "react-native": "*" },
          },
          'exports.gh = require("react-native-gesture-handler");\n',
        ],
      },
    );
    const { state, configured, globTestFiles } = await run({ id: "lib1001", from });
    expect(globTestFiles).toHaveBeenCalled();
    expect(nodeOwned(state)).toEqual([]);
    expect(state.external).toEqual(configured.external);
    expect(state.policy).toEqual(configured.policy);
    expect(state.context).toEqual(configured.context);
  });

  it("does not count expo as loaded through a package that only lists it as an optional peer", async () => {
    const { state, configured, globTestFiles } = await run({
      files: {
        "test-only.test.ts":
          'import { test } from "vitest";\nimport { s } from "opt-expo";\ntest("runs", () => s);\n',
        "node_modules/opt-expo/package.json": `${JSON.stringify({
          name: "opt-expo",
          version: "1.0.0",
          main: "index.js",
          peerDependencies: { expo: "*" },
          peerDependenciesMeta: { expo: { optional: true } },
        })}\n`,
        "node_modules/opt-expo/index.js": "exports.s = 1;\n",
      },
    });
    expect(globTestFiles).toHaveBeenCalled();
    expect(nodeOwned(state)).not.toContain("expo");
    expect(state.external).toEqual(configured.external);
    expect(state.policy).toEqual(configured.policy);
    expect(state.context).toEqual(configured.context);
  });
});

describe("each project of one reactNative() keeps its own ownership", () => {
  const plain = 'import { test } from "vitest";\ntest("runs", () => {});\n';
  const files = { "plain.test.ts": plain };
  const onlyA = (file: string) => file === "test-only.test.ts";
  const onlyB = (file: string) => file === "plain.test.ts";

  async function pair() {
    // B alone first: the fixture is materialised in the same directory every time.
    const alonePlugin = newPlugin();
    const alone = await finish(
      alonePlugin,
      await prepare(alonePlugin, fixture({ files }), [], onlyB),
    );
    const plugin = newPlugin();
    // Two projects at one root, as a `projects` list with two includes gives: A's test
    // imports expo, B's does not.
    const root = fixture({ files });
    const a = await finish(plugin, await prepare(plugin, root, [], onlyA));
    const b = await finish(plugin, await prepare(plugin, root, [], onlyB));
    return { plugin, root, a, b, alone };
  }

  it("leaves the other project as it was alone, at the same root", async () => {
    const { a, b, alone } = await pair();
    expect(nodeOwned(a.state)).toContain("expo");
    expect(nodeOwned(alone.state)).not.toContain("expo");
    expect(b.state).toEqual(alone.state);
    expect(b.cacheKey).toBe(alone.cacheKey);
    expect(a.cacheKey).not.toBe(b.cacheKey);
  });

  // A file of expo's: Node's in A, not in B.
  const expoFile = (root: string) => {
    const dir = fs.realpathSync(path.join(root, "node_modules/expo"));
    const main = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")).main;
    return fs.realpathSync(path.join(dir, main));
  };

  it("guards each project's transforms with its own policy", async () => {
    const { plugin, root, a, b } = await pair();
    const file = expoFile(root);
    const hook = plugin.transform as unknown as
      | { handler: Plugin["transform"] }
      | Plugin["transform"];
    const handler = typeof hook === "function" ? hook : hook.handler;
    const transform = (config: unknown) =>
      handler.call({ environment: { getTopLevelConfig: () => config } }, "", file);
    expect(() => transform(a.viteConfig)).toThrow(
      expect.objectContaining({ code: "MODULE_OWNER_CONFLICT" }),
    );
    expect(() => transform(b.viteConfig)).not.toThrow();
  });

  it("gives the coverage provider each project's own policy", async () => {
    const { root, a, b } = await pair();
    const file = expoFile(root);
    const toolchain = { needsTransform: () => false, transformRN: () => "" };
    expect(nodeSource(file, { vite: { config: a.viteConfig } }, toolchain)).not.toBeNull();
    expect(nodeSource(file, { vite: { config: b.viteConfig } }, toolchain)).toBeNull();
  });

  it("names a project whose config carries no ownership, rather than using another's", async () => {
    const { plugin } = await pair();
    expect(() => plugin.api.nativeOwnership({ root: "/elsewhere" })).toThrow(
      expect.objectContaining({ code: "CONTEXT_INVALID" }),
    );
  });
});

describe("detection without a test-only peer costs what it did", () => {
  // A declared React Native package `a` whose optional peers the walk already holds: `b`,
  // declared too, and `c`, its own dependency. Neither needs `a`'s imports read.
  it("reads no runtime file of a package whose peers the walk already reached", () => {
    const root = fs.mkdtempSync(path.join(work, "walk-cost-"));
    const write = (rel: string, value: unknown) => {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(
        path.join(root, rel),
        typeof value === "string" ? value : `${JSON.stringify(value)}\n`,
      );
    };
    write("package.json", { name: "app", dependencies: { a: "*", b: "*" } });
    write("node_modules/a/package.json", {
      name: "a",
      main: "index.js",
      dependencies: { c: "*" },
      peerDependencies: { b: "*", c: "*", "react-native": "*" },
      peerDependenciesMeta: { b: { optional: true }, c: { optional: true } },
    });
    write("node_modules/a/index.js", 'require("b");\nrequire("c");\n');
    for (const name of ["b", "c"]) {
      write(`node_modules/${name}/package.json`, {
        name,
        main: "index.js",
        peerDependencies: { "react-native": "*" },
      });
      write(`node_modules/${name}/index.js`, "exports.x = 1;\n");
    }
    const read = vi.spyOn(fs, "readFileSync");
    try {
      const detected = detectEcosystemPackages(root);
      // Not vacuous: all three are detected, so `a` was walked.
      expect(detected).toEqual(expect.arrayContaining(["a", "b", "c"]));
      const sourceReads = read.mock.calls.filter(
        ([file]) => typeof file === "string" && file.endsWith(path.join("a", "index.js")),
      );
      expect(sourceReads).toEqual([]);
    } finally {
      read.mockRestore();
    }
  });
});

describe("the test files' import scan", () => {
  const dir = () => fs.mkdtempSync(path.join(work, "scan-"));
  const files = (count: number) => {
    const at = dir();
    return Array.from({ length: count }, (_, i) => {
      const file = path.join(at, `t${i}.test.ts`);
      fs.writeFileSync(file, `import "peer-${i}";\n`);
      return file;
    });
  };
  const parser = babelParser(process.cwd())!;

  it("reads every file under its limit", () => {
    const list = files(3);
    const scan = testFileImports(list, parser, path.dirname(list[0]), 3);
    expect(scan).toEqual({ names: new Set(["peer-0", "peer-1", "peer-2"]), truncated: false });
  });

  it("stops at its limit, test files first, and says so", () => {
    const list = files(3);
    const scan = testFileImports(list, parser, path.dirname(list[0]), 2);
    expect(scan).toEqual({ names: new Set(["peer-0", "peer-1"]), truncated: true });
  });

  it("parses only a file whose text names a package, and still follows the others", () => {
    const at = dir();
    const write = (rel: string, text: string) => {
      fs.mkdirSync(path.dirname(path.join(at, rel)), { recursive: true });
      fs.writeFileSync(path.join(at, rel), text);
      return path.join(at, rel);
    };
    const test = write("a.test.ts", 'import "./helpers/one";\n');
    write("helpers/one.ts", 'export * from "./two";\n');
    write("helpers/two.ts", 'import "expo";\n');
    const parse = vi.fn(parser);
    const scan = testFileImports([test], parse, at);
    expect(scan.names).toEqual(new Set(["expo"]));
    expect(parse.mock.calls.map(([, options]) => options)).toHaveLength(1);
  });

  it("follows relative imports anywhere in the workspace, and never into node_modules", () => {
    const at = dir();
    const write = (rel: string, text: string) => {
      fs.mkdirSync(path.dirname(path.join(at, rel)), { recursive: true });
      fs.writeFileSync(path.join(at, rel), text);
    };
    write("repo/package.json", '{ "private": true, "workspaces": ["packages/*"] }\n');
    write("repo/packages/lib/package.json", '{ "name": "lib" }\n');
    // A monorepo's shared helper, above the package under test.
    write("repo/test-utils/index.ts", 'import "expo";\n');
    write("repo/node_modules/inside/index.js", 'require("installed-only");\n');
    write("outside.ts", 'import "not-the-workspace";\n');
    write(
      "repo/packages/lib/a.test.ts",
      'import "../../test-utils";\nimport "../../node_modules/inside";\nimport "../../../outside";\n',
    );
    const lib = path.join(at, "repo/packages/lib");
    expect(workspaceRootOf(lib)).toBe(path.join(at, "repo"));
    const scan = testFileImports([path.join(lib, "a.test.ts")], parser, workspaceRootOf(lib));
    expect(scan.names).toEqual(new Set(["expo"]));
  });
});
