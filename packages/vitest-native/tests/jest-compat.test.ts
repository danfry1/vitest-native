/**
 * Unit coverage for the shipped jest-compat shims. End-to-end validation (the
 * `@jest/globals` alias + setup wiring against a real jest-coupled suite) lives in
 * the real-app bakeoff; see docs/migrating-from-jest.md.
 */
import fs from "node:fs";
import { describe, it, expect, vi } from "vitest";
import { jestCompatAliases, jestCompatSetup, jestMockTransform } from "../src/jest-compat/index.js";
import { SETUP_ACCESSOR } from "../src/jest-compat/transform.js";
import { isVitestNativeError } from "../src/errors.mjs";

describe("jest-compat: jestMockTransform (hoist + CJS interop)", () => {
  // The plugin's transform hook needs a rollup-style `this.parse`; vitest runs in
  // a Vite pipeline, so reuse the project's installed acorn via a tiny shim.
  const plugin = jestMockTransform();
  // Reuse Vite's parseAst — the same parser rollup's `this.parse` uses in prod.
  const { parseAst } = require("vite");
  const parse = (code: string) => parseAst(code);
  // Vite's resolveId, for the factories' `jest.requireActual` specifiers: project source
  // through a relative path or an alias, a package, a virtual module, JSON, and nothing.
  const resolve = async (spec: string, importer: string) => {
    expect(importer).toBe("/proj/src/foo.test.tsx");
    if (spec === "./data.json") return { id: "/proj/src/data.json" };
    if (spec.startsWith("./")) return { id: `/proj/src/${spec.slice(2)}.ts` };
    if (spec.startsWith("@/")) return { id: `/proj/src/${spec.slice(2)}.ts` };
    if (spec === "pkg") return { id: "/proj/node_modules/pkg/index.js" };
    if (spec === "ext") return { id: "/proj/src/ext.ts", external: true };
    if (spec === "virtual:x") return { id: "\0virtual:x" };
    return null;
  };
  // Synchronous unless a factory calls jest.requireActual, whose specifiers it resolves.
  const run = (code: string, id = "/proj/src/foo.test.tsx"): any => {
    const t = plugin.transform as (this: any, c: string, i: string) => unknown;
    return t.call({ parse, resolve }, code, id);
  };
  /**
   * The output between the setup accessor, which a file using a factory starts with, and
   * the import of `vi` a file that does not import it ends with (#818).
   */
  const body = (code: string) => {
    expect(code.startsWith(SETUP_ACCESSOR)).toBe(true);
    expect(code.endsWith(IMPORT_VI)).toBe(true);
    return code.slice(SETUP_ACCESSOR.length, -IMPORT_VI.length);
  };
  const IMPORT_VI = '\nimport { vi } from "vitest";\n';
  const hoistRe = /\b(?:vi|vitest)\s*\.\s*(?:mock|unmock|hoisted|doMock|doUnmock)\s*\(/;

  it("turns a jest.mock / jest.unmock inside a function into vi.doMock / vi.doUnmock (#573)", () => {
    const out = run(
      [
        "const setup = () => {",
        "  jest.mock('./a', () => ({ a: 1 }));",
        "  jest.unmock('./b');",
        "};",
        "jest.mock('./c', () => ({ c: 1 }));",
      ].join("\n"),
    ).code;
    expect(out).toMatch(/vi\.doMock\('\.\/a'/);
    expect(out).toMatch(/vi\.doUnmock\(/);
    expect(out).toMatch(/vi\.mock\('\.\/c'/);
    expect(out).not.toMatch(/vi\.mock\('\.\/a'/);
  });

  it("rewrites the jest object of hoistable calls to vi, unregistering unmocks", () => {
    const out = run(["jest.unmock('x');", "jest.doUnmock('z');"].join("\n"));
    expect(out).not.toBeNull();
    const lines = out!.code.split("\n");
    // The specifier is still what Vitest receives; the Node-side registry forgets the
    // module at the same (hoisted) position.
    expect(lines[0]).toBe("vi.unmock((globalThis.__vnJestUnmock?.(import.meta.url, 'x'), 'x'));");
    expect(lines[1]).toBe("vi.doUnmock((globalThis.__vnJestUnmock?.(import.meta.url, 'z'), 'z'));");
  });

  it("registers mock/doMock factories with the Node-side registry, and matches the hoist regex", () => {
    const out = run("jest.mock('m', () => ({ a: 1 }));");
    expect(hoistRe.test(out!.code)).toBe(true);
    // The factory is registered in a vi.hoisted beside the call, which Vitest hoists
    // with it, and vi.mock keeps an inline function as its factory.
    expect(body(out!.code)).toBe(
      "vi.hoisted(() => globalThis.__vnJestMock?.(import.meta.url, 'm', () => ({ a: 1 })));\n" +
        "vi.mock('m', () => __vn_jest_compat__(\"__vnJestMocked\")(import.meta.url, 'm'));",
    );
    // Not a statement of its own (or not hoisted): registered where it is evaluated.
    expect(body(run("jest.doMock('m', () => () => null)")!.code)).toBe(
      "vi.doMock('m', (globalThis.__vnJestMock?.(import.meta.url, 'm', () => () => null), " +
        "() => __vn_jest_compat__(\"__vnJestMocked\")(import.meta.url, 'm')))",
    );
  });

  it("keeps vi.mock's factory an inline function, which Vitest's prewarm requires", async () => {
    // @vitest/mocker's hoistMocks reports `hasFactory` only for an arrow or function
    // expression, and Vitest 5's prewarmModuleGraph skips the mocked module's graph
    // only when it is set.
    const out = await run(
      "jest.mock('m', () => ({ a: jest.requireActual('./x') }));\nimport a from 'b';",
    );
    const calls = (parse(out!.code) as any).body.filter(
      (s: any) =>
        s.type === "ExpressionStatement" && s.expression.callee?.property?.name === "mock",
    );
    expect(calls).toHaveLength(1);
    expect(calls[0].expression.arguments[1].type).toBe("ArrowFunctionExpression");
    expect(calls[0].expression.arguments[1].params).toHaveLength(0);
  });

  // babel-plugin-jest-hoist follows `jest` imported from @jest/globals under any local
  // name; `import { jest as mockJest }` was not hoisted or registered (#833).
  describe("the jest object under another name", () => {
    const registered = (out: string, spec: string) =>
      expect(body(out)).toContain(
        `vi.hoisted(() => globalThis.__vnJestMock?.(import.meta.url, '${spec}'`,
      );

    it.each([
      ["a renamed import", "import { jest as mockJest } from '@jest/globals';", "mockJest"],
      ["a namespace import", "import * as globals from '@jest/globals';", "globals.jest"],
      ["a string-named import", "import { 'jest' as mockJest } from '@jest/globals';", "mockJest"],
      [
        "the jest-compat shim",
        "import { jest as j } from 'vitest-native/jest-compat/jest-globals';",
        "j",
      ],
      [
        "a destructured require",
        "const { jest: mockJest } = require('@jest/globals');",
        "mockJest",
      ],
      ["a required namespace", "const globals = require('@jest/globals');", "globals.jest"],
      ["a require's jest member", "const mockJest = require('@jest/globals').jest;", "mockJest"],
    ])("hoists and registers a mock made through %s", (_form, binding, ref) => {
      const out = run(
        [binding, `${ref}.mock('./a', () => ({ a: ${ref}.fn() }));`, `${ref}.unmock('b');`].join(
          "\n",
        ),
      ).code;
      registered(out, "./a");
      expect(out).toContain("vi.mock('./a', () => __vn_jest_compat__(\"__vnJestMocked\")");
      expect(out).toContain("vi.unmock((globalThis.__vnJestUnmock?.(import.meta.url, 'b'), 'b'));");
      expect(out).not.toContain(`${ref}.mock(`);
      // The factory still reads the binding it was written with.
      expect(out).toContain(`({ a: ${ref}.fn() })`);
    });

    it("makes a renamed jest.mock inside a function a doMock", () => {
      const out = run(
        [
          "import { jest as mockJest } from '@jest/globals';",
          "const setup = () => { mockJest.mock('./a', () => ({ a: 1 })); };",
        ].join("\n"),
      ).code;
      expect(out).toMatch(/vi\.doMock\('\.\/a'/);
    });

    it("moves a renamed jest.requireActual of project source to Vite", async () => {
      const out = await run(
        [
          "import { jest as mockJest } from '@jest/globals';",
          "mockJest.mock('./api', () => ({ ...mockJest.requireActual('./api'), x: 1 }));",
        ].join("\n"),
      );
      expect(out.code).toContain("await vi.importActual('./api')");
    });

    it("leaves a mock method of anything else alone", () => {
      expect(
        run(
          [
            "import { jest as mockJest } from 'other';",
            "mockJest.mock('./a', () => ({}));",
            "api.mock('./b');",
          ].join("\n"),
        ),
      ).toBeNull();
    });

    it.each([
      ["a further name", "const j = mockJest;", "j.mock('./a');", "const j = mockJest", "j.mock"],
      [
        "a destructured method",
        "const { mock } = mockJest;",
        "mock('./a');",
        "{ mock } = mockJest",
        "mock",
      ],
      [
        "a method's alias",
        "const hoist = mockJest.doMock;",
        "hoist('./a');",
        "hoist = mockJest.doMock",
        "hoist",
      ],
      [
        "the global's further name",
        "const j = jest;",
        "j.unmock('./a');",
        "const j = jest",
        "j.unmock",
      ],
    ])("fails by name for a mock call through %s", (_form, alias, call, shown, name) => {
      let thrown: any;
      try {
        run(["import { jest as mockJest } from '@jest/globals';", alias, call].join("\n"));
      } catch (error) {
        thrown = error;
      }
      expect(thrown?.code).toBe("JEST_BINDING_NOT_FOLLOWED");
      expect(thrown.message).toContain(shown.startsWith("const") ? shown.slice(6) : shown);
      expect(thrown.message).toContain("foo.test.tsx:2");
      expect(thrown.message).toContain(`\`${name}(…)\` call on line 3`);
    });

    it("lets a further name be used for anything but a mock call", () => {
      expect(() =>
        run(["const j = jest;", "const fn = j.fn();", "jest.mock('./a', () => ({}));"].join("\n")),
      ).not.toThrow();
    });

    // requireActual is never hoisted, so it works at run time under any name, as in Jest.
    it.each([
      ["a destructured requireActual", "const { requireActual } = jest;", "requireActual('./x');"],
      ["requireActual's alias", "const actual = jest.requireActual;", "actual('./x');"],
      ["a further name's requireActual", "const j = jest;", "j.requireActual('./x');"],
    ])("lets %s through", (_form, alias, call) => {
      expect(() => run([alias, call, "jest.mock('./a', () => ({}));"].join("\n"))).not.toThrow();
    });

    it("reports a Program-level alias even in a file with no jest.mock( text", () => {
      expect(() => run(["const j = jest;", "j.mock('./a');"].join("\n"))).toThrow(
        expect.objectContaining({ code: "JEST_BINDING_NOT_FOLLOWED" }),
      );
      expect(() => run(["const hoist = jest.doMock;", "hoist('./a');"].join("\n"))).toThrow(
        expect.objectContaining({ code: "JEST_BINDING_NOT_FOLLOWED" }),
      );
    });

    it("leaves a local mock() alone: another function's destructure, a parameter, a local", () => {
      const local = [
        "function a() { const { mock } = jest; return mock; }",
        "function b(mock) { mock('./x'); }",
        "function c() { const j = jest; }",
        "function d(j) { j.mock('./y'); }",
        "jest.fn();",
        // A global helper of the same name: only a Program-level alias is followed.
        "mock('./w');",
      ].join("\n");
      expect(() => run(local)).not.toThrow();
      const shadowed = [
        "const { mock } = jest;",
        "function b(mock) { mock('./x'); }",
        "{ const mock = () => {}; mock('./y'); }",
        "try {} catch (mock) { mock('./z'); }",
        "function g() { if (1) { var mock = () => {}; } mock('./v'); }",
        "const j = jest;",
        "function e(j) { j.mock('./u'); }",
      ].join("\n");
      expect(() => run(shadowed)).not.toThrow();
      expect(() => run(`${shadowed}\nmock('./a');`)).toThrow(
        expect.objectContaining({ code: "JEST_BINDING_NOT_FOLLOWED" }),
      );
    });

    it("leaves an alias that is reassigned alone", () => {
      expect(() =>
        run(["let j = jest;", "j = makeOther();", "j.mock('./a');"].join("\n")),
      ).not.toThrow();
    });

    it("does not rewrite a namespace or a renamed jest that a parameter shadows", () => {
      const out = run(
        [
          "import * as g from '@jest/globals';",
          "import { jest as mockJest } from '@jest/globals';",
          "function f(g, mockJest) { g.jest.mock('./a', () => ({})); mockJest.mock('./c'); }",
          "g.jest.mock('./b', () => ({}));",
        ].join("\n"),
      ).code;
      expect(out).toContain("g.jest.mock('./a'");
      expect(out).toContain("mockJest.mock('./c')");
      expect(out).toContain("vi.mock('./b'");
    });

    it("leaves a jest imported from another module alone", () => {
      expect(
        run(["import { jest } from 'other';", "jest.mock('./a', () => ({}));"].join("\n")),
      ).toBeNull();
    });

    it("parses only a file that names jest and a mock method", () => {
      const t = plugin.transform as (this: any, c: string, i: string) => unknown;
      let parsed = 0;
      const counting = (code: string) => {
        parsed += 1;
        return parse(code);
      };
      const id = "/proj/src/foo.test.tsx";
      t.call({ parse: counting, resolve }, "import { expect } from '@jest/globals';", id);
      t.call({ parse: counting, resolve }, "api.mock('./a');", id);
      t.call({ parse: counting, resolve }, "jest.fn(); const x = 1;", id);
      // A mock function's record names `mock`, but no hoisted method.
      t.call(
        { parse: counting, resolve },
        "const fn = jest.fn(); fn(); expect(fn.mock.calls).toHaveLength(1); fn.mock .results;",
        id,
      );
      expect(parsed).toBe(0);
      t.call(
        { parse: counting, resolve },
        "import { jest as j } from '@jest/globals'; j.mock('./a');",
        id,
      );
      expect(parsed).toBe(1);
    });
  });

  describe("a factory's require of project source", () => {
    const viaVite = (spec: string) =>
      `(await __vn_jest_compat__("__vnFactoryRequire")(import.meta.url, ${spec}, () => import(${spec})))`;

    it("loads through Vite in the async variant, mock-aware as Jest's registry is", async () => {
      const factory = "() => { const { defaults } = require('@/schema'); return { defaults }; }";
      const out = await run(`jest.mock('@/persisted', ${factory});`);
      expect(body(out.code)).toContain(
        `async () => { const { defaults } = ${viaVite("'@/schema'")}; return { defaults }; }`,
      );
      // The synchronous original stays registered first, for a Node-side load.
      expect(body(out.code)).toContain(`'@/persisted', ${factory}, async`);
    });

    it("leaves a require of the module the factory mocks, which cannot await itself", async () => {
      const out = await run("jest.mock('./a', () => ({ ...require('./a'), x: 1 }));");
      expect(out.code).not.toContain("__vnFactoryRequire");
      expect(out.code).not.toContain("async");
    });

    it("leaves packages, nested functions, and a file that binds `require` itself", async () => {
      for (const code of [
        "jest.mock('./a', () => ({ ...require('pkg') }));",
        "jest.mock('./a', () => ({ read: () => require('./b').read() }));",
        "const require = createRequire(import.meta.url);\njest.mock('./a', () => require('./b'));",
      ]) {
        const out = await run(code);
        expect(out.code, code).not.toContain("__vnFactoryRequire");
      }
    });

    it("moves both kinds in one factory", async () => {
      const out = await run(
        "jest.mock('./a', () => ({ ...jest.requireActual('./a'), b: require('./b') }));",
      );
      expect(body(out.code)).toContain(
        `async () => ({ ...(__vn_jest_compat__("__vnActualExports")(await vi.importActual('./a'))), b: ${viaVite("'./b'")} })`,
      );
    });
  });

  describe("a factory's jest.requireActual of project source", () => {
    const lookup = (spec: string) =>
      `vi.mock(${spec}, () => __vn_jest_compat__("__vnJestMocked")(import.meta.url, ${spec}));`;
    const viaVite = (spec: string) =>
      `(__vn_jest_compat__("__vnActualExports")(await vi.importActual(${spec})))`;

    it("loads through Vite in an async variant, registered after the original", async () => {
      const factory = "() => ({ ...jest.requireActual('./api'), other: jest.fn() })";
      const out = await run(`jest.mock('./api', ${factory});`);
      expect(body(out.code)).toBe(
        `vi.hoisted(() => globalThis.__vnJestMock?.(import.meta.url, './api', ${factory}, ` +
          `async () => ({ ...${viaVite("'./api'")}, other: jest.fn() })));\n` +
          lookup("'./api'"),
      );
    });

    it("does so for any specifier Vite resolves to project source, aliases included", async () => {
      const out = await run(
        "jest.mock('@/api', function () { const a = jest.requireActual(`@/api`); return a; });",
      );
      expect(body(out.code)).toContain(
        `async function () { const a = ${viaVite("`@/api`")}; return a; }`,
      );
    });

    it("keeps a factory that is already async, async once", async () => {
      const out = await run("jest.mock('./a', async () => jest.requireActual('./a'));");
      expect(body(out.code)).toContain(`, async () => ${viaVite("'./a'")})`);
      expect(out.code).not.toContain("async async");
    });

    it("moves only the project-source calls of a factory that mixes them", async () => {
      const out = await run(
        "jest.mock('./a', () => ({ ...jest.requireActual('pkg'), ...jest.requireActual('./a') }));",
      );
      expect(body(out.code)).toContain(
        `async () => ({ ...jest.requireActual('pkg'), ...${viaVite("'./a'")} })`,
      );
    });

    it("leaves packages, externals, virtual modules, non-source and unresolved specifiers", async () => {
      for (const spec of ["pkg", "ext", "virtual:x", "./data.json", "missing"]) {
        const factory = `() => ({ ...jest.requireActual('${spec}') })`;
        const out = await run(`jest.mock('m', ${factory});`);
        expect(body(out.code)).toBe(
          `vi.hoisted(() => globalThis.__vnJestMock?.(import.meta.url, 'm', ${factory}));\n` +
            lookup("'m'"),
        );
      }
    });

    it("leaves calls in nested functions and class bodies, which run after the factory", async () => {
      const factory =
        "() => ({ read: () => jest.requireActual('./a').read(), " +
        "get b() { return jest.requireActual('./a').b; }, " +
        "C: class { m() { return jest.requireActual('./a'); } x = jest.requireActual('./a'); }, " +
        "f: function () { return jest.requireActual('./a'); } })";
      const out = await run(`jest.mock('./a', ${factory});`);
      expect(out.code).not.toContain("importActual");
      expect(out.code).not.toContain("async");
    });

    it("leaves a generator factory, which cannot be made async", async () => {
      const out = await run("jest.mock('./a', function* () { yield jest.requireActual('./a'); });");
      expect(out.code).not.toContain("importActual");
    });

    it("replaces a factory no Node-side load can reach, a computed specifier's", async () => {
      const out = await run("jest.mock(name(), () => jest.requireActual('./a'));");
      expect(body(out.code)).toBe(
        `vi.mock(name(), () => __vn_jest_compat__("__vnInteropMock")((async () => ${viaVite("'./a'")})()));`,
      );
    });

    it("moves a doMock factory's call as well", async () => {
      const out = await run("jest.doMock('./a', () => jest.requireActual('./a'))");
      expect(body(out.code)).toContain(
        `'./a', () => jest.requireActual('./a'), async () => ${viaVite("'./a'")})`,
      );
    });

    it("produces code that parses", async () => {
      const out = await run(
        "jest.mock('./api', () => ({ ...jest.requireActual('./api'), x: 1 }));\nimport a from './api';",
      );
      expect(() => parse(out.code)).not.toThrow();
    });

    describe("decides who owns the actual module as the engine does", () => {
      // reactNative()'s policy: a detected workspace package is Node's, project source
      // Vite's, anything else left to Vitest.
      const decideFile = (file: string) => ({
        owner: file.startsWith("/proj/packages/ui/")
          ? "node"
          : file.startsWith("/proj/src/")
            ? "vite"
            : "vitest-default",
      });
      const resolveOwned = async (spec: string) =>
        ({
          "@ui/button": { id: "/proj/packages/ui/src/button.ts" },
          "@/api": { id: "/proj/src/api.ts" },
          "@shared/util": { id: "/shared/src/util.ts" },
        })[spec] ?? null;
      const runIn = async (code: string, deps: { inline?: unknown; external?: unknown } = {}) => {
        const owned = jestMockTransform();
        const native = { name: "vitest-native", api: { nativeOwnership: () => ({ decideFile }) } };
        (owned.configResolved as (c: unknown) => void)({
          plugins: [native, owned],
          test: { server: { deps } },
        });
        const t = owned.transform as (this: any, c: string, i: string) => any;
        return (await t.call({ parse, resolve: resolveOwned }, code, "/proj/src/foo.test.tsx"))
          .code as string;
      };
      const partial = (spec: string) =>
        `jest.mock('${spec}', () => ({ ...jest.requireActual('${spec}'), x: jest.fn() }));`;

      it("leaves a module the policy gives Node outside node_modules", async () => {
        expect(await runIn(partial("@ui/button"))).not.toContain("importActual");
      });

      it("moves a module the policy gives Vite", async () => {
        expect(await runIn(partial("@/api"))).toContain(viaVite("'@/api'"));
      });

      it("moves source the policy leaves to Vitest, which inlines it", async () => {
        expect(await runIn(partial("@shared/util"))).toContain(viaVite("'@shared/util'"));
      });

      it("asks for the policy of its own project, whose resolved config holds it", async () => {
        // One reactNative() can serve several projects, each with its own policy on its
        // config: the stub answers with this project's only when handed this config.
        const owned = jestMockTransform();
        const config: Record<string, unknown> = { test: { server: { deps: {} } } };
        const native = {
          name: "vitest-native",
          api: {
            nativeOwnership: (asked: unknown) =>
              asked === config ? { decideFile } : { decideFile: () => ({ owner: "vite" }) },
          },
        };
        config.plugins = [native, owned];
        (owned.configResolved as (c: unknown) => void)(config);
        const t = owned.transform as (this: any, c: string, i: string) => any;
        const out = await t.call(
          { parse, resolve: resolveOwned },
          partial("@ui/button"),
          "/proj/src/foo.test.tsx",
        );
        expect(out.code).not.toContain("importActual");
      });

      it("leaves source a server.deps.external pattern names, unless an inline one does", async () => {
        const external = [/\/shared\//];
        expect(await runIn(partial("@shared/util"), { external })).not.toContain("importActual");
        expect(await runIn(partial("@shared/util"), { external, inline: [/util/] })).toContain(
          viaVite("'@shared/util'"),
        );
        expect(await runIn(partial("@shared/util"), { external, inline: true })).toContain(
          viaVite("'@shared/util'"),
        );
      });
    });
  });

  it("falls back to the plain CJS interop wrapper for a computed specifier", () => {
    // Repeating a non-literal specifier would evaluate it twice.
    const out = run("jest.mock(name(), () => () => null)");
    expect(body(out!.code)).toContain('__vn_jest_compat__("__vnInteropMock")(');
    expect(out!.code).not.toContain("__vnJestMock");
    expect(hoistRe.test(out!.code)).toBe(true);
  });

  // The accessor runs in the test file's scope, where a global's name may be declared.
  it("names jestCompatSetup in a file that declares Object and Error", () => {
    const accessor = new Function(
      "vi",
      `class Object {}\nclass Error {}\n${SETUP_ACCESSOR}; return __vn_jest_compat__;`,
    )({ hoisted: (fn: () => unknown) => fn() });
    let error: any;
    try {
      accessor("__vnJestMocked");
    } catch (e) {
      error = e;
    }
    expect(isVitestNativeError(error)).toBe(true);
    expect(error.code).toBe("JEST_COMPAT_SETUP_MISSING");
  });

  // Without the setup the factory used to fail with "__vnJestMocked is not a function".
  it("names jestCompatSetup when a factory runs without the setup", () => {
    const out = run("jest.mock('m', () => ({ a: 1 }));")!.code;
    const accessor = new Function("vi", `${SETUP_ACCESSOR}; return __vn_jest_compat__;`)({
      hoisted: (fn: () => unknown) => fn(),
    });
    let error: any;
    try {
      accessor("__vnJestMocked");
    } catch (e) {
      error = e;
    }
    expect(isVitestNativeError(error)).toBe(true);
    expect(error.code).toBe("JEST_COMPAT_SETUP_MISSING");
    expect(error.message).toMatch(/^\[vitest-native\] .*jestCompatSetup/);
    // Vitest hoists the accessor with the mocks, so a factory can reach it.
    expect(hoistRe.test(out.split("\n")[0])).toBe(true);
    // With the setup, the setup's global is what the factory calls.
    const installed = () => "installed";
    (globalThis as any).__vnJestMockedProbe = installed;
    try {
      expect(accessor("__vnJestMockedProbe")).toBe(installed);
    } finally {
      delete (globalThis as any).__vnJestMockedProbe;
    }
  });

  it("leaves a factory-less mock as it is", () => {
    const out = run("jest.mock('m')");
    expect(out!.code).toBe(`vi.mock('m')${IMPORT_VI}`);
  });

  it("leaves non-hoistable jest.* calls untouched", () => {
    const src =
      "const f = jest.fn(); jest.requireActual('react'); jest.mocked(f); jest.spyOn(o,'m');";
    expect(run(src)).toBeNull();
  });

  it("ignores node_modules and non-source files", () => {
    expect(run("jest.mock('x', () => ({}))", "/proj/node_modules/lib/index.js")).toBeNull();
    expect(run("jest.mock('x', () => ({}))", "/proj/src/data.json")).toBeNull();
  });

  it("returns a sourcemap", () => {
    const out = run("jest.mock('m', () => ({ a: 1 }))") as any;
    expect(out.map).toBeTruthy();
    expect(out.map.mappings).toBeTypeOf("string");
  });
});

describe("jest-compat: jestMockInterop (CJS interop semantics)", () => {
  let jestMockInterop: (m: unknown) => any;
  it("loads the helper", async () => {
    ({ jestMockInterop } = await import("../src/jest-compat/interop.mjs"));
    expect(typeof jestMockInterop).toBe("function");
  });

  it("a named-only object becomes its own default export", () => {
    const exports = { a: 1, b: 2 };
    const ns = jestMockInterop(exports);
    expect(ns.default).toBe(exports); // `import X from` → whole object
    expect(ns.a).toBe(1); // `import { a }` still works
  });

  it("a function factory return is exposed as default", () => {
    const Component = () => null;
    const ns = jestMockInterop(Component);
    expect(ns.default).toBe(Component);
  });

  it("respects an existing __esModule shape", () => {
    const esm = { __esModule: true, default: "d", a: 1 };
    const ns = jestMockInterop(esm);
    expect(ns.default).toBe("d");
    expect(Object.keys(ns)).toEqual(["__esModule", "default", "a"]);
  });

  it("respects an explicit default key", () => {
    const m = { default: "d", a: 1 };
    const ns = jestMockInterop(m);
    expect(ns.default).toBe("d");
    expect(ns.a).toBe(1);
  });

  it("does not run a getter until the export is read, and reads it live", () => {
    // A factory runs during the hoisted imports, before the test file's `let`s are
    // initialised, so a getter over one threw at interop time when the copy was a
    // spread. Jest reads the property only when the app does.
    let reads = 0;
    let value = "first";
    const exports = {
      get IS_WEB() {
        reads++;
        return value;
      },
    };
    const ns = jestMockInterop(exports);
    expect(reads).toBe(0);
    expect(ns.IS_WEB).toBe("first");
    value = "second";
    expect(ns.IS_WEB).toBe("second");
    expect(ns.default).toBe(exports);
  });

  it("reads an accessor through the module, as an importer does in Jest", () => {
    // `jest.requireActual('react-native')` is a proxy whose overrides live in its get
    // trap; copying the getter itself would bypass them and read the original.
    const real = {
      get Platform() {
        return { OS: "ios" };
      },
    };
    const overridden = new Proxy(real, {
      get: (target, key) => (key === "Platform" ? { OS: "android" } : Reflect.get(target, key)),
    });
    expect(jestMockInterop(overridden).Platform).toEqual({ OS: "android" });
    // ...and runs with the module as `this`.
    const withSibling = {
      a: 1,
      get b() {
        return (this as { a: number }).a + 1;
      },
    };
    expect(jestMockInterop(withSibling).b).toBe(2);
  });

  it("copies data properties and function statics as the spread did", () => {
    const exports = { a: 1, fn: () => 2 };
    const ns = jestMockInterop(exports);
    expect({ ...ns }).toEqual({ a: 1, fn: exports.fn, default: exports });
    ns.a = 5; // still a plain writable copy
    expect(ns.a).toBe(5);
    expect(exports.a).toBe(1);
    const Component = Object.assign(() => null, { displayName: "C" });
    expect(jestMockInterop(Component).displayName).toBe("C");
  });

  it("reports a missing export as present and undefined, as Jest's CommonJS does", () => {
    // Vitest's mock proxy throws `No "x" export is defined` when `!(x in exports)`.
    for (const exports of [{ a: 1 }, { __esModule: true, default: "d" }, () => null]) {
      const ns = jestMockInterop(exports);
      expect("applicationId" in ns).toBe(true);
      expect(ns.applicationId).toBeUndefined();
      // Enumeration still sees only the real members, and it is never a thenable.
      expect(Object.keys(ns)).not.toContain("applicationId");
      expect("then" in ns).toBe(false);
    }
  });

  it("passes null/undefined through", () => {
    expect(jestMockInterop(null)).toBeNull();
    expect(jestMockInterop(undefined)).toBeUndefined();
  });

  it("applies interop to a promised module rather than to the promise", async () => {
    // A promise has no own enumerable keys and no `default`, so the object branch
    // turned it into `{ default: Promise }` — the named exports disappeared and
    // Vitest reported them missing from a vi.mock the author never wrote.
    const exports = { a: 1 };
    const ns = await jestMockInterop(Promise.resolve(exports));
    expect(ns.a).toBe(1);
    expect(ns.default).toBe(exports);
  });

  it("leaves an already-ES-shaped promised module alone", async () => {
    const esm = { __esModule: true, default: "d", a: 1 };
    const ns = await jestMockInterop(Promise.resolve(esm));
    expect(ns.default).toBe("d");
    expect(ns.a).toBe(1);
  });

  it("does not mistake a module exporting `then` for a promise", () => {
    // Both shapes matter, and the function one is the dangerous half: awaiting a
    // thenable calls then(resolve, reject), which for an ordinary exported function
    // never settles — the file would hang instead of failing.
    for (const m of [{ then: 42 }, { then: () => "not a promise" }]) {
      const ns = jestMockInterop(m);
      expect(ns.then).toBe(m.then);
      expect(ns.default).toBe(m);
    }
  });
});

describe("jest-compat: jest.fn / jest.spyOn follow Jest under `new`", () => {
  type Jest = typeof vi;
  let jest: Jest;
  let createJestObject: (v: typeof vi) => unknown;
  it("loads the jest object", async () => {
    ({ createJestObject } = await import("../src/jest-compat/jest-object.mjs"));
    jest = createJestObject(vi) as Jest;
    expect(typeof jest.fn).toBe("function");
  });

  it("constructs with an arrow implementation and returns its object", () => {
    // jest-mock applies the implementation even under `new`; Vitest constructs it,
    // and an arrow function is not a constructor.
    const instance = { fetch: 1 };
    const viaImplementation = jest.fn().mockImplementation(() => instance);
    const viaFactory = jest.fn(() => instance);
    const viaOnce = jest.fn().mockImplementationOnce(() => instance);
    for (const Ctor of [viaImplementation, viaFactory, viaOnce]) {
      expect(new (Ctor as unknown as new () => unknown)()).toBe(instance);
      expect(vi.isMockFunction(Ctor)).toBe(true);
      expect(Ctor.mock.calls).toEqual([[]]);
      expect(Ctor.mock.instances).toEqual([instance]);
    }
  });

  it("returns the fresh instance when the implementation returns a primitive", () => {
    const Ctor = jest.fn().mockImplementation(function (this: { x?: number }) {
      this.x = 1;
    }) as unknown as new () => { x: number };
    expect(new Ctor().x).toBe(1);
    const Arrow = jest.fn(() => 42) as unknown as new () => object;
    expect(new Arrow()).toBeInstanceOf(Arrow);
  });

  it("the value helpers are defined through mockImplementation, as in jest-mock", async () => {
    const value = { v: 1 };
    const Returning = jest.fn().mockReturnValue(value) as unknown as new () => unknown;
    expect(new Returning()).toBe(value);
    const Once = jest.fn().mockReturnValueOnce(value) as unknown as new () => unknown;
    expect(new Once()).toBe(value);
    const resolved = jest.fn().mockResolvedValue(value);
    await expect(resolved()).resolves.toBe(value);
    const rejected = jest.fn().mockRejectedValueOnce(new Error("no"));
    await expect(rejected()).rejects.toThrow("no");
  });

  it("keeps the rest of the mock API, and reports the implementation that was passed", () => {
    const impl = (a: number) => a * 2;
    const f = jest.fn(impl);
    expect(f(2)).toBe(4);
    expect(f.getMockImplementation()).toBe(impl);
    expect(f.length).toBe(1);
    f.mockReturnValue(7);
    expect(f(1)).toBe(7);
    f.mockReset();
    expect(f(3)).toBe(6); // reset restores the jest.fn(impl) implementation
    expect(jest.mocked(f)).toBe(f);
    // A mock passed to jest.fn is returned as it is, as vi.fn does.
    const existing = vi.fn();
    expect(jest.fn(existing)).toBe(existing);
  });

  it("jest.spyOn gets the same semantics", () => {
    const mod = {
      Api: class {
        real = true;
      },
    };
    const spy = jest.spyOn(mod, "Api").mockImplementation(() => ({ fetch: 2 }));
    expect(new mod.Api()).toEqual({ fetch: 2 });
    spy.mockRestore();
  });

  it("jest.spyOn on an arrow, with no implementation set, calls it under `new`", () => {
    // jest-mock's spyOn installs `function () { return original.apply(this, arguments) }`;
    // Vitest constructs the original, and an arrow is not a constructor.
    const makeClient = (url: string) => ({ url });
    const mod = { makeClient };
    const spy = jest.spyOn(mod, "makeClient");
    const New = mod.makeClient as unknown as new (url: string) => unknown;
    expect(new New("a")).toEqual({ url: "a" });
    expect(spy).toHaveBeenCalledWith("a");
    expect(spy.getMockImplementation()).toBeUndefined(); // as for a bare vi spy
    spy.mockImplementation(() => ({ url: "mocked" }));
    expect(new New("b")).toEqual({ url: "mocked" });
    spy.mockReset(); // back to the original, still callable under `new`
    expect(new New("c")).toEqual({ url: "c" });
    expect(spy.getMockImplementation()).toBeUndefined();
    spy.mockRestore();
    expect(mod.makeClient).toBe(makeClient);
  });

  it("jest.spyOn leaves a mock it did not create alone, even behind an accessor", () => {
    const existing = vi.fn();
    const ownMethods = existing.mockReturnValue;
    const mod = {
      get makeClient() {
        return existing;
      },
    };
    expect(jest.spyOn(mod, "makeClient")).toBe(existing);
    expect(existing.mockReturnValue).toBe(ownMethods);
  });

  it("assigning jest.fn / jest.spyOn replaces them on jest only", () => {
    const own = createJestObject(vi) as Jest;
    const replacement = (() => "patched") as unknown as Jest["fn"];
    own.fn = replacement;
    expect(own.fn).toBe(replacement);
    expect(vi.fn).not.toBe(replacement);
    const spyOn = (() => "patched") as unknown as Jest["spyOn"];
    own.spyOn = spyOn;
    expect(own.spyOn).toBe(spyOn);
    expect(vi.spyOn).not.toBe(spyOn);
  });

  it("leaves vi.fn itself unchanged", () => {
    expect(jest.isMockFunction).toBe(vi.isMockFunction);
    const viMock = vi.fn().mockImplementation(() => ({}));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(() => new (viMock as unknown as new () => unknown)()).toThrow(/not a constructor/);
    } finally {
      warn.mockRestore();
    }
  });
});

describe("jest-compat: helper", () => {
  it("jestCompatSetup is the setup-file specifier", () => {
    expect(jestCompatSetup).toBe("vitest-native/jest-compat/setup");
  });

  it("jestCompatAliases maps the jest-only modules to vitest-backed shims", () => {
    expect(jestCompatAliases()).toEqual({
      "@jest/globals": "vitest-native/jest-compat/jest-globals",
      "@testing-library/jest-native/extend-expect": "vitest-native/jest-compat/extend-expect-noop",
    });
  });
});

describe("jest-compat: @jest/globals shim", () => {
  it("re-exports vitest globals and maps jest -> vi", async () => {
    const shim = await import("../src/jest-compat/jest-globals.mjs");
    expect(typeof shim.expect).toBe("function");
    expect(typeof shim.describe).toBe("function");
    expect(typeof shim.it).toBe("function");
    // jest === vi: has the core mock factory
    expect(typeof shim.jest.fn).toBe("function");
    const f = shim.jest.fn();
    f("x");
    expect(f).toHaveBeenCalledWith("x");
  });
});

describe("jest-compat: extend-expect no-op", () => {
  it("default export is an empty object", async () => {
    const noop = await import("../src/jest-compat/noop.mjs");
    expect(noop.default).toEqual({});
  });
});

describe("jest-compat: setup", () => {
  it("installs a `jest` global backed by vi with sync requireActual", async () => {
    await import("../src/jest-compat/setup.mjs");
    const jestGlobal = (globalThis as { jest?: typeof vi }).jest;
    expect(jestGlobal).toBeDefined();
    expect(typeof jestGlobal!.fn).toBe("function");
    expect(typeof jestGlobal!.requireActual).toBe("function");
    // requireActual resolves a real module synchronously (use react — no Flow).
    const React = jestGlobal!.requireActual("react") as { createElement: unknown };
    expect(typeof React.createElement).toBe("function");
  });

  it("sets JEST_WORKER_ID from Vitest's pool id, as Jest's 1-based worker id", async () => {
    const previous = process.env.JEST_WORKER_ID;
    delete process.env.JEST_WORKER_ID;
    try {
      vi.resetModules();
      await import("../src/jest-compat/setup.mjs");
      expect(process.env.JEST_WORKER_ID).toBe(process.env.VITEST_POOL_ID);
      expect(Number(process.env.JEST_WORKER_ID)).toBeGreaterThanOrEqual(1);
      // A value already in the environment is the user's, and is left alone.
      process.env.JEST_WORKER_ID = "7";
      vi.resetModules();
      await import("../src/jest-compat/setup.mjs");
      expect(process.env.JEST_WORKER_ID).toBe("7");
    } finally {
      if (previous === undefined) delete process.env.JEST_WORKER_ID;
      else process.env.JEST_WORKER_ID = previous;
    }
  });

  it("the jest global constructs a jest.fn with an arrow implementation", async () => {
    await import("../src/jest-compat/setup.mjs");
    const jestGlobal = (globalThis as { jest?: typeof vi }).jest!;
    const Ctor = jestGlobal.fn().mockImplementation(() => ({ fetch: 1 }));
    expect(new (Ctor as unknown as new () => unknown)()).toEqual({ fetch: 1 });
    // ...while members installed on vi stay reachable through it.
    expect((jestGlobal as { requireActual?: unknown }).requireActual).toBe(
      (vi as { requireActual?: unknown }).requireActual,
    );
  });

  // Outside the hot runtime nothing else clears jest.mock registrations, and a watch
  // rerun of the same file in a reused worker kept the previous run's: clearing was
  // keyed on Vitest's `filepath` changing.
  it("starts each evaluation, so each test file, with an empty jest.mock registry", async () => {
    const g = globalThis as Record<string, any>;
    vi.resetModules();
    await import("../src/jest-compat/setup.mjs");
    g.__vnJestMock(import.meta.url, "vn-virtual-registry-probe", () => ({}));
    const registry = g.__vitest_native_jest_registry;
    expect(registry.isEmpty()).toBe(false);
    vi.resetModules();
    await import("../src/jest-compat/setup.mjs");
    expect(g.__vitest_worker__.filepath).toBeTypeOf("string");
    expect(registry.isEmpty()).toBe(true);
  });

  it("installs a global `require` so jest.mock factories can require() synchronously", async () => {
    await import("../src/jest-compat/setup.mjs");
    const req = (globalThis as { require?: (m: string) => unknown }).require;
    expect(typeof req).toBe("function");
    const React = req!("react") as { createElement: unknown };
    expect(typeof React.createElement).toBe("function");
  });
});

describe("jest-compat: unsupported Jest APIs are signposts, not TypeErrors", () => {
  it("createMockFromModule / genMockFromModule / deepUnmock throw actionable errors", async () => {
    await import("../src/jest-compat/setup.mjs");
    const jestGlobal = (globalThis as { jest?: Record<string, (...a: unknown[]) => unknown> })
      .jest!;
    for (const name of ["createMockFromModule", "genMockFromModule", "deepUnmock"]) {
      expect(() => jestGlobal[name]("x")).toThrow(
        /no Vitest equivalent.*errors#JEST_API_UNSUPPORTED/s,
      );
    }
  });

  it("retryTimes warns once and continues (does not crash the suite)", async () => {
    await import("../src/jest-compat/setup.mjs");
    const jestGlobal = (globalThis as { jest?: { retryTimes: (n: number) => void } }).jest!;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(() => jestGlobal.retryTimes(3)).not.toThrow();
      jestGlobal.retryTimes(3);
      const warnings = warn.mock.calls.filter((c) => String(c[0]).includes("retryTimes"));
      expect(warnings).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  });
});

describe("jest-compat shims for require()", () => {
  it("has a file for every jestCompatAliases() target, the one its export names", async () => {
    const { JEST_COMPAT_SHIM_FILES } = await import("../src/jest-compat/aliases.mjs");
    const manifest = JSON.parse(
      fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    ) as { exports: Record<string, { import?: string }> };
    const targets = Object.values(jestCompatAliases());
    expect(Object.keys(JEST_COMPAT_SHIM_FILES).sort()).toEqual([...targets].sort());
    for (const target of targets) {
      const exported = manifest.exports[`./${target.slice("vitest-native/".length)}`]?.import;
      expect(exported, target).toBe(
        `./dist/jest-compat/${(JEST_COMPAT_SHIM_FILES as Record<string, string>)[target].slice(2)}`,
      );
    }
  });
});
