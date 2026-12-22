// The runtime behind the interop a compiled ES module's default and namespace imports get
// (esmImportInterop in esm-interop.mjs, which explains the rule). Every file the engine
// compiles from an ES module requires this file by absolute path and calls it: the code
// added to that file reads nothing else, so a module that binds a global's name cannot
// break it. This module runs in its own scope, where the globals are real.

/** Marks the exports of a file the engine compiled from an ES module (non-enumerable). */
export const ESM_EXPORTS_MARK = "vitest-native.esm";
/** Where the shared interop runtime lives on globalThis; the suffix is its revision. */
export const ESM_INTEROP_RUNTIME = "vitest-native.esmInterop.3";

// One runtime per realm, shared through globalThis, so every compiled file shares one
// namespace cache (a CommonJS module is one namespace object for every importer, as in
// Node), even where two installs of vitest-native are loaded.
function install() {
  const key = Symbol.for(ESM_INTEROP_RUNTIME);
  const installed = globalThis[key];
  if (installed) return installed;
  const marked = Symbol.for(ESM_EXPORTS_MARK);
  const hasOwn = Object.prototype.hasOwnProperty;
  const namespaces = new WeakMap();
  const nodeNamespaces = new WeakMap();
  const isEsm = (e) =>
    e[marked] === true || Object.prototype.toString.call(e) === "[object Module]";
  const hasDefault = (e) => isEsm(e) || "default" in e;
  const defaultOf = (e) => {
    const d = e.default;
    return d === void 0 && !("default" in e) ? e : d;
  };
  const getter = (f, e, k) => {
    Object.defineProperty(f, k, {
      enumerable: true,
      configurable: true,
      get: () => e[k],
    });
  };
  const runtime = {
    mark(exports) {
      Object.defineProperty(exports, marked, { value: true });
    },
    interopDefault(e) {
      if (!e || !e.__esModule) return { default: e };
      if (hasDefault(e)) return e;
      return {
        get default() {
          return defaultOf(e);
        },
      };
    },
    interopWildcard(e, t) {
      if (e === null || (typeof e != "object" && typeof e != "function")) {
        return { __proto__: null, default: e };
      }
      const lazy = !t && !!e.__esModule;
      if (lazy && hasDefault(e)) return e;
      const cache = t ? nodeNamespaces : namespaces;
      if (cache.has(e)) return cache.get(e);
      const f = { __proto__: null };
      for (const k in e) {
        if (k === "default" || !hasOwn.call(e, k)) continue;
        if (lazy) getter(f, e, k);
        else {
          const i = Object.getOwnPropertyDescriptor(e, k);
          if (i && (i.get || i.set)) Object.defineProperty(f, k, i);
          else f[k] = e[k];
        }
      }
      if (lazy) Object.defineProperty(f, "default", { get: () => defaultOf(e) });
      else f.default = e;
      cache.set(e, f);
      return f;
    },
  };
  Object.defineProperty(globalThis, key, { value: runtime, configurable: true });
  return runtime;
}

const runtime = install();
export const mark = runtime.mark;
export const interopDefault = runtime.interopDefault;
export const interopWildcard = runtime.interopWildcard;
