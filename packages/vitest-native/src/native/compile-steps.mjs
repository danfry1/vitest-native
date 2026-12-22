// The one place this engine wraps Node's `Module.prototype._compile`, which every module
// Node's CommonJS loader compiles goes through, an ES module reached by `require()` too.
import Module from "node:module";

let run = null;

/**
 * Wrap every later compile in `step(next)`, a function with `_compile`'s own `this` and
 * arguments that calls `next` with them. A step added later runs outside the earlier ones.
 */
export function addCompileStep(step) {
  if (run === null) {
    run = Module.prototype._compile;
    Module.prototype._compile = function (...args) {
      return run.apply(this, args);
    };
  }
  run = step(run);
}
