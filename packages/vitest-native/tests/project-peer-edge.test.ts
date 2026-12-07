/**
 * A library tested in its own repository lists the React Native packages it builds on only
 * as peers, and pnpm installs them. Detection reads the project's peers by what loads: one
 * its source imports is a candidate, as a declared dependency is (#977). One it never
 * imports is not, so Expo's runtime is not installed for a project that does not load expo
 * (#432).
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

const write = (file: string, content: string | Record<string, unknown>) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    typeof content === "string" ? content : `${JSON.stringify(content, null, 2)}\n`,
  );
};

type Library = {
  /** The library's source; it imports the peer unless given. */
  source?: string;
  /** How the library lists the peer package. */
  peer?: "peer" | "dependency";
  /** Whether pnpm installed the peer. */
  installed?: boolean;
  /** The peer's name: an Expo-like package, or `expo` itself. */
  name?: string;
};

/**
 * A pnpm-shaped library repository: packages in a store, each linked where its dependent
 * resolves it. The library declares react-native and lists `name` (React Native, with a
 * dependency only its own directory resolves) as a peer.
 */
function library({
  source = 'export { thing } from "PEER";\n',
  peer = "peer",
  installed = true,
  name = "expo-ish",
}: Library = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vn-project-peer-")));
  roots.push(root);
  const store = (pkg: string) =>
    path.join(root, "node_modules", ".pnpm", `${pkg.replace("/", "+")}@1.0.0`, "node_modules", pkg);
  const add = (pkg: string, fields: Record<string, unknown>) => {
    write(path.join(store(pkg), "package.json"), {
      name: pkg,
      version: "1.0.0",
      main: "index.js",
      ...fields,
    });
    write(path.join(store(pkg), "index.js"), "module.exports = {};\n");
  };
  add("react-native", {});
  add(name, { peerDependencies: { "react-native": "*" }, dependencies: { "core-ish": "*" } });
  add("core-ish", {});
  const link = (target: string, at: string) => {
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.symlinkSync(target, at, "junction");
  };
  link(store("core-ish"), path.join(path.dirname(store(name)), "core-ish"));
  write(path.join(root, "package.json"), {
    name: "my-rn-lib",
    version: "1.0.0",
    main: "src/index.ts",
    ...(peer === "peer"
      ? { peerDependencies: { [name]: "*", "react-native": "*" } }
      : { dependencies: { [name]: "*" } }),
    devDependencies: { "react-native": "*" },
  });
  write(path.join(root, "src", "index.ts"), source.replace("PEER", name));
  link(store("react-native"), path.join(root, "node_modules", "react-native"));
  if (installed) link(store(name), path.join(root, "node_modules", name));
  return root;
}

describe("ecosystem detection: a project's own peer (#977)", () => {
  it("detects an installed peer the project's source imports, and walks it", () => {
    expect(detectEcosystemPackages(library())).toEqual(
      expect.arrayContaining(["expo-ish", "core-ish"]),
    );
  });

  it("detects it as a declared dependency is (control)", () => {
    expect(detectEcosystemPackages(library({ peer: "dependency" }))).toEqual(
      expect.arrayContaining(["expo-ish", "core-ish"]),
    );
  });

  it("does not walk a peer the source never imports, or imports only as a type", () => {
    // Installed, it is still detected by the installed-package scan, which does not walk
    // what it finds; only expo is exempt from that scan (see the expo test below).
    for (const source of [
      "export const plain = 1;\n",
      'import type { Thing } from "PEER";\nexport type T = Thing;\n',
      '// import { thing } from "PEER";\nexport const plain = 1;\n',
    ]) {
      expect(detectEcosystemPackages(library({ source })), source).not.toContain("core-ish");
    }
  });

  it("does not detect a peer that is not installed", () => {
    const detected = detectEcosystemPackages(library({ installed: false }));
    expect(detected).not.toContain("expo-ish");
    expect(detected).not.toContain("core-ish");
  });

  it("detects a peer-only expo only when the source imports it (#432)", () => {
    expect(detectEcosystemPackages(library({ name: "expo" }))).toEqual(
      expect.arrayContaining(["expo", "core-ish"]),
    );
    const unused = detectEcosystemPackages(
      library({ name: "expo", source: "export const plain = 1;\n" }),
    );
    expect(unused).not.toContain("expo");
    expect(unused).not.toContain("core-ish");
  });
});
