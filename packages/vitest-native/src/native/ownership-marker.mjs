// The ownership guard's Vite half (ownership-ledger.mjs, viteMarkerFor): a module Vite runs
// that may bind `Symbol` or `globalThis` imports this file, by absolute path, and calls
// `vite` as it finishes evaluating.
// The call is appended in that module's scope, where the module may bind any global's
// name (react-native-svg's `class Symbol`, a `var globalThis`), so it reads only its
// import; this module runs in its own scope, where the globals are real. It imports
// nothing, so Vite running it adds no module to the graph. Its body is OWNERSHIP_ACCESS
// (ownership-ledger.mjs), which a test holds it to.
export const vite = (key, file) =>
  globalThis[Symbol.for("vitest-native.node-dispatch")]?.channel("ownership").vite?.(key, file);
