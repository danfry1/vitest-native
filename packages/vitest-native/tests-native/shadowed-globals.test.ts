/**
 * Code the engine adds to a module runs in that module's scope, so it must not read a
 * global by a name the module can declare. react-native-svg declares `class Symbol`
 * (src/elements/Symbol.tsx); the ownership guard's marker, appended to every module Vite
 * compiles, called `Symbol.for` and threw "Symbol.for is not a function" there, and the
 * import interop added to every module Node compiles did the same. Each fixture declares
 * `Symbol`, `WeakMap` and `Map` and is loaded one way: through Vite (`import`) and through
 * Node (`require`).
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import ViaVite, * as viaVite from "./fixtures/shadowed-globals/via-vite";

const viaNode = createRequire(import.meta.url)("./fixtures/shadowed-globals/via-node.ts");

describe("a module that declares globals' names", () => {
  it.each([
    ["Vite", { ...viaVite, default: ViaVite }],
    ["Node", viaNode],
  ])("loads through %s with its own classes and its imports", (_, module) => {
    expect(new module.default().kind).toBe("local Symbol");
    expect(typeof module.WeakMap).toBe("function");
    expect(module.Map).not.toBe(globalThis.Map);
    expect(module.imported).toEqual({ defaultImport: "function", namespaceImport: "function" });
  });
});
