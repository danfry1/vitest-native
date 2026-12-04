/**
 * An installed optional peer that a reached package loads is an edge of the dependency
 * walk (#975).
 *
 * A workspace library lists `expo` as an optional peer (and a devDependency, so it is
 * installed), and its source imports it. The app declares only the library. `expo` is
 * detected and compiled, but when no optional peer was ever an edge, its dependencies
 * were not: Node ran expo-modules-core's ES module build as published, and every test
 * file failed to link. Optional decides only whether a peer is installed; once it
 * resolves from the package, the package's import loads it, as under Metro and Jest. A
 * peer nothing loads (expo's optional web peers) is still not followed.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { detectEcosystemPackages } from "../src/native/ecosystem.js";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
});

const write = (file: string, value: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
};
const link = (target: string, at: string) => {
  fs.mkdirSync(path.dirname(at), { recursive: true });
  fs.symlinkSync(target, at, "junction");
};

type Ui = {
  /** How @w/ui lists expo-ish. */
  expo: "optional-peer" | "dependency";
  /** @w/ui's index.js; it imports expo-ish unless given. */
  source?: string;
  /** @w/ui's `exports` leave out ./package.json, so it is not detected, only reached. */
  undetected?: boolean;
};

/**
 * A pnpm-shaped workspace: installed packages in a store, each linked where its dependent
 * resolves it. @w/app declares @w/ui and react-native; @w/ui declares react-native and
 * lists expo-ish; expo-ish (React Native) depends on core-ish, which only expo-ish's
 * directory resolves.
 */
function workspace({
  expo,
  source = 'module.exports = require("expo-ish");\n',
  undetected = false,
}: Ui) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vn-optional-peer-")));
  roots.push(root);
  write(path.join(root, "package.json"), { name: "w", private: true, workspaces: ["packages/*"] });
  const store = (name: string) =>
    path.join(root, "node_modules", ".pnpm", `${name}@1.0.0`, "node_modules", name);
  const installed: Record<string, Record<string, unknown>> = {
    "react-native": {},
    "expo-ish": { peerDependencies: { "react-native": "*" }, dependencies: { "core-ish": "*" } },
    "core-ish": {},
  };
  for (const [name, fields] of Object.entries(installed)) {
    write(path.join(store(name), "package.json"), {
      name,
      version: "1.0.0",
      main: "index.js",
      ...fields,
    });
    write(path.join(store(name), "index.js"), "module.exports = {};\n");
  }
  link(store("core-ish"), path.join(path.dirname(store("expo-ish")), "core-ish"));
  link(store("react-native"), path.join(path.dirname(store("expo-ish")), "react-native"));

  const app = path.join(root, "packages", "app");
  const ui = path.join(root, "packages", "ui");
  write(path.join(app, "package.json"), {
    name: "@w/app",
    version: "1.0.0",
    dependencies: { "@w/ui": "workspace:*", "react-native": "*" },
  });
  write(path.join(ui, "package.json"), {
    name: "@w/ui",
    version: "1.0.0",
    main: "index.js",
    ...(undetected ? { exports: { ".": "./index.js" } } : {}),
    dependencies: { "react-native": "*", ...(expo === "dependency" ? { "expo-ish": "*" } : {}) },
    ...(expo === "optional-peer"
      ? {
          peerDependencies: { "expo-ish": "*" },
          peerDependenciesMeta: { "expo-ish": { optional: true } },
          devDependencies: { "expo-ish": "*" },
        }
      : {}),
  });
  write(path.join(ui, "index.js"), source);
  link(ui, path.join(app, "node_modules", "@w", "ui"));
  link(store("react-native"), path.join(app, "node_modules", "react-native"));
  link(store("react-native"), path.join(ui, "node_modules", "react-native"));
  link(store("expo-ish"), path.join(ui, "node_modules", "expo-ish"));
  return app;
}

describe("ecosystem detection: an installed optional peer a reached package loads (#975)", () => {
  it("is walked, so its dependencies are compiled", () => {
    const detected = detectEcosystemPackages(workspace({ expo: "optional-peer" }));
    expect(detected).toContain("expo-ish");
    expect(detected).toContain("core-ish");
  });

  it("is walked as a declared dependency is (control)", () => {
    const detected = detectEcosystemPackages(workspace({ expo: "dependency" }));
    expect(detected).toEqual(expect.arrayContaining(["expo-ish", "core-ish"]));
  });

  it("is detected but not walked when the package never loads it", () => {
    const detected = detectEcosystemPackages(
      workspace({ expo: "optional-peer", source: "module.exports = {};\n" }),
    );
    expect(detected).toContain("expo-ish");
    expect(detected).not.toContain("core-ish");
  });

  it("is walked from a workspace library that is reached but not detected", () => {
    // The library's exports leave out ./package.json, so only the reached-member seed
    // finds it, and that seed read only its `dependencies`.
    const detected = detectEcosystemPackages(
      workspace({ expo: "optional-peer", undetected: true }),
    );
    expect(detected).not.toContain("@w/ui");
    expect(detected).toEqual(expect.arrayContaining(["expo-ish", "core-ish"]));
  });

  it("is not walked from a reached library that never loads it", () => {
    const detected = detectEcosystemPackages(
      workspace({ expo: "optional-peer", undetected: true, source: "module.exports = {};\n" }),
    );
    expect(detected).not.toContain("core-ish");
  });
});

/**
 * The same rule for any package, not only Expo: an installed library (a hoisted install)
 * lists a gesture library as an optional peer and requires it; the gesture library depends
 * on a package that ships JSX and declares no react-native, which only the walk can find.
 */
describe("ecosystem detection: an installed library's optional peer it loads", () => {
  function hoisted(loads: boolean, peerInstalled = true) {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vn-optional-peer-")));
    roots.push(root);
    write(path.join(root, "package.json"), {
      name: "app",
      dependencies: { "react-native": "*", "kit-ish": "*" },
    });
    const pkg = (name: string, manifest: Record<string, unknown>, index: string) => {
      const dir = path.join(root, "node_modules", name);
      write(path.join(dir, "package.json"), {
        name,
        version: "1.0.0",
        main: "index.js",
        ...manifest,
      });
      write(path.join(dir, "index.js"), index);
    };
    pkg("react-native", {}, "module.exports = {};\n");
    pkg(
      "kit-ish",
      {
        peerDependencies: { "react-native": "*", "gesture-ish": "*" },
        peerDependenciesMeta: { "gesture-ish": { optional: true } },
      },
      loads ? 'module.exports = require("gesture-ish");\n' : "module.exports = {};\n",
    );
    if (peerInstalled) {
      pkg(
        "gesture-ish",
        { peerDependencies: { "react-native": "*" }, dependencies: { "jsx-internals": "*" } },
        'module.exports = require("jsx-internals");\n',
      );
      pkg("jsx-internals", {}, "module.exports = () => <View />;\n");
    }
    return root;
  }

  it("compiles the peer's dependencies when the library loads it", () => {
    expect(detectEcosystemPackages(hoisted(true))).toEqual(
      expect.arrayContaining(["kit-ish", "gesture-ish", "jsx-internals"]),
    );
  });

  it("does not walk it when the library never loads it", () => {
    expect(detectEcosystemPackages(hoisted(false))).not.toContain("jsx-internals");
  });

  it("has nothing to walk when the optional peer is not installed", () => {
    const detected = detectEcosystemPackages(hoisted(true, false));
    expect(detected).toContain("kit-ish");
    expect(detected).not.toContain("gesture-ish");
  });
});
