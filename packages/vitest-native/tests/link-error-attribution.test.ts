/**
 * Node's link error ("The requested module './X' does not provide an export named 'Y'")
 * carries no importer and no package. explainUncompiledDependency names an uncompiled
 * dependency for it only when compiling would fix it: an import of that name by that exact
 * request resolves, as the engine resolves a compiled load, to a file that exports it (#975).
 *
 * The request is extensionless, as expo-modules-core's `./EventEmitter` is: only the
 * engine's loader resolves it, so Node's error is given here as Node words it, and the
 * negative cases Node's real loader produces are in scan-found-dependency.test.ts.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { explainUncompiledDependency } from "../src/native/explain.mjs";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
});

/** Installed packages under one root: name → files under build/ (and its manifest). */
function install(
  packages: Record<string, { files: Record<string, string>; dependencies?: string[] }>,
) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vn-link-error-")));
  roots.push(root);
  const dirs: Record<string, string> = {};
  for (const [name, { files, dependencies = [] }] of Object.entries(packages)) {
    const dir = path.join(root, "node_modules", name);
    dirs[name] = dir;
    fs.mkdirSync(path.join(dir, "build"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({
        name,
        main: "build/index.js",
        dependencies: Object.fromEntries(dependencies.map((d) => [d, "*"])),
      }),
    );
    for (const [file, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, "build", file)), { recursive: true });
      fs.writeFileSync(path.join(dir, "build", file), text);
    }
  }
  const entries = Object.entries(dirs).map(([name, dir]) => [dir, name, "rn-undeclared"]);
  return { dirs, entries };
}

/** Node's link error, as require(esm) throws it: no stack frame in any file of the graph. */
function linkError(request: string, name: string) {
  const err = new SyntaxError(
    `The requested module '${request}' does not provide an export named '${name}'`,
  );
  err.stack = `${err.name}: ${err.message}\n    at ModuleJobSync.runSync (node:internal/modules/esm/module_job:400:35)`;
  return err;
}

function explain(
  packages: Parameters<typeof install>[0],
  entered: string,
  request: string,
  name: string,
) {
  const { dirs, entries } = install(packages);
  const file = path.join(dirs[entered], "build", "index.js");
  return { dirs, error: explainUncompiledDependency(linkError(request, name), file, entries) };
}

describe("a link error in an uncompiled dependency (#975)", () => {
  it("is named when the file the import resolves to exports the name", () => {
    const { dirs, error } = explain(
      {
        core: {
          files: {
            "index.js": "export { EventEmitter } from './EventEmitter';\n",
            "EventEmitter.js": "export const EventEmitter = globalThis.EventEmitter;\n",
          },
        },
      },
      "core",
      "./EventEmitter",
      "EventEmitter",
    );
    expect(error?.code).toBe("UNDECLARED_DEPENDENCY_UNCOMPILED");
    expect(error?.message).toContain(`'core' (${dirs.core}) ships source Node can't run`);
    expect(error?.message).toContain(path.join(dirs.core, "build", "EventEmitter.js"));
    expect(error?.message).toContain("reactNative({ transform: ['core'] })");
  });

  it("follows the platform file the engine resolves, not a sibling of the same name", () => {
    const files = (ios: string, plain: string) => ({
      core: {
        files: {
          "index.js": "export { Emitter } from './EventEmitter';\n",
          "EventEmitter.ios.js": ios,
          "EventEmitter.js": plain,
        },
      },
    });
    const named = explain(
      files("export class Emitter {}\n", "export default {};\n"),
      "core",
      "./EventEmitter",
      "Emitter",
    );
    expect(named.error?.message).toContain(
      path.join(named.dirs.core, "build", "EventEmitter.ios.js"),
    );
    // The iOS file wins and lacks the name; that EventEmitter.js exports it is no evidence.
    const missing = explain(
      files("export default {};\n", "export class Emitter {}\n"),
      "core",
      "./EventEmitter",
      "Emitter",
    );
    expect(missing.error).toBeNull();
  });

  it("names the dependency whose file fails to link, not the one Node entered", () => {
    const { dirs, error } = explain(
      {
        entry: { files: { "index.js": "export * from 'core';\n" }, dependencies: ["core"] },
        core: {
          files: {
            "index.js": "export { Emitter } from './EventEmitter';\n",
            "EventEmitter.js": "export const Emitter = 1;\n",
          },
        },
      },
      "entry",
      "./EventEmitter",
      "Emitter",
    );
    expect(error?.message).toContain(`'core' (${dirs.core}) ships source Node can't run`);
  });

  it("is left as Node's own when the name is only aliased, commented out or type-only", () => {
    for (const thing of [
      "const Nope = 1;\nexport { Nope as thing };\n",
      "// export const Nope = 1;\n/* export { Nope }; */\nexport const thing = 1;\n",
    ]) {
      const { error } = explain(
        {
          core: {
            files: {
              "index.js": "export { Nope } from './Thing';\n",
              "Thing.js": thing,
              "other/Thing.js": "export const Nope = 1;\n",
            },
          },
        },
        "core",
        "./Thing",
        "Nope",
      );
      expect(error, thing).toBeNull();
    }
    const typeOnly = explain(
      {
        core: {
          files: {
            "index.js": "export { Nope } from './Thing';\n",
            "Thing.ts":
              "type Nope = number;\nexport { type Nope };\nexport type { Nope as Also };\n",
          },
        },
      },
      "core",
      "./Thing",
      "Nope",
    );
    expect(typeOnly.error).toBeNull();
  });

  it("is left as Node's own when no file imports the name by that request", () => {
    const { error } = explain(
      {
        core: {
          files: {
            "index.js": "export { Other } from './EventEmitter';\n",
            "EventEmitter.js": "export const Emitter = 1;\nexport const Other = 2;\n",
          },
        },
      },
      "core",
      "./EventEmitter",
      "Emitter",
    );
    expect(error).toBeNull();
  });
});
