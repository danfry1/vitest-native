/**
 * Code the engine adds to a module runs in that module's scope, so a global's name the
 * module binds must not break it, and the module's own bindings stay exactly as written.
 * react-native-svg declares `class Symbol` (src/elements/Symbol.tsx): the ownership
 * guard's marker, appended to every module Vite compiles, called `Symbol.for` and threw
 * "Symbol.for is not a function" there, and the import interop added to every module Node
 * compiles did the same. Each fixture binds one name and is loaded one way: through Vite
 * (`import`) or through Node (`require`).
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import ObjectViaVite, * as objectViaVite from "./fixtures/shadowed-globals/Object-via-vite";
import GlobalThisViaVite, * as globalThisViaVite from "./fixtures/shadowed-globals/globalThis-via-vite";
import BothViaVite, * as bothViaVite from "./fixtures/shadowed-globals/symbol-and-globalthis-via-vite";
import SymbolViaVite, * as symbolViaVite from "./fixtures/shadowed-globals/Symbol-via-vite";
import WeakMapViaVite, * as weakMapViaVite from "./fixtures/shadowed-globals/WeakMap-via-vite";

const load = createRequire(import.meta.url);
const viaVite = {
  Symbol: { ...symbolViaVite, default: SymbolViaVite },
  WeakMap: { ...weakMapViaVite, default: WeakMapViaVite },
  globalThis: { ...globalThisViaVite, default: GlobalThisViaVite },
  Object: { ...objectViaVite, default: ObjectViaVite },
};
const viaNode = (name: string) => load(`./fixtures/shadowed-globals/${name}-via-node.ts`);

describe("a module that binds a global's name", () => {
  it.each(
    ["Symbol", "WeakMap", "globalThis", "Object"].flatMap((name) => [
      ["Vite", name, () => viaVite[name as keyof typeof viaVite]],
      ...(name === "Object" ? [] : [["Node", name, () => viaNode(name)]]),
    ]),
  )("loads through %s with its own %s, as written", (_, name, module) => {
    const loaded = (module as () => Record<string, unknown>)();
    const fn = loaded.default as (() => void) & { kind: string };
    expect(fn.name).toBe(name);
    expect(String(fn)).toMatch(new RegExp(`^function ${name}\\s*\\(\\)\\s*\\{\\s*\\}$`));
    expect(fn.kind).toBe("local");
    expect(loaded.seenByEval).toBe("local");
    expect(loaded.imported).toEqual({ defaultImport: "function", namespaceImport: "function" });
  });

  // Babel's own CommonJS header, `Object.defineProperty(exports, "__esModule", …)`, reads
  // `Object` before the module's code runs: a module that binds it fails under any Babel
  // CommonJS pipeline, before any code of ours, as it did before.
  it("fails through Node in Babel's own header for a module that binds Object", () => {
    expect(() => viaNode("Object")).toThrow(/Object\.defineProperty is not a function/);
  });

  it("loads through Vite with its own Symbol and globalThis together", () => {
    expect(new BothViaVite().kind).toBe("local Symbol");
    expect(bothViaVite.own).toBe("local globalThis");
    expect(bothViaVite.defaultImport).toBe("function");
  });
});
