/**
 * Code the engine adds to a module runs in that module's scope, so a global's name the
 * module binds must not break it. react-native-svg declares `class Symbol`
 * (src/elements/Symbol.tsx); the ownership guard's marker, appended to every module Vite
 * compiles, called `Symbol.for` and threw "Symbol.for is not a function" there, and the
 * import interop added to every module Node compiles did the same. Each fixture is loaded
 * one way: through Vite (`import`) and through Node (`require`). One pair binds `Symbol`,
 * `Object`, `WeakMap` and `Map`; the other binds `globalThis` itself, which loaded before and must
 * still load.
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import * as globalThisViaVite from "./fixtures/shadowed-globals/globalthis-via-vite";
import ViaVite, * as viaVite from "./fixtures/shadowed-globals/via-vite";

const load = createRequire(import.meta.url);

describe("a module that binds globals' names", () => {
  it.each([
    ["Vite", { ...viaVite, default: ViaVite }],
    ["Node", load("./fixtures/shadowed-globals/via-node.ts")],
  ])("loads through %s with its own Symbol, Object, WeakMap and Map", (_, module) => {
    expect(new module.default().kind).toBe("local Symbol");
    expect(typeof module.WeakMap).toBe("function");
    expect(module.Object).not.toBe(globalThis.Object);
    expect(module.Map).not.toBe(globalThis.Map);
    expect(module.imported).toEqual({ defaultImport: "function", namespaceImport: "function" });
  });

  it.each([
    ["Vite", globalThisViaVite],
    ["Node", load("./fixtures/shadowed-globals/globalthis-via-node.ts")],
  ])("loads through %s with its own globalThis", (_, module) => {
    expect(module.own).toBe("local globalThis");
    expect(module.imported).toEqual({ defaultImport: "function", namespaceImport: "function" });
  });
});
