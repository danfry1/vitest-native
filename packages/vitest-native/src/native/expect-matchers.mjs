// The matchers and equality testers a test file adds to Vitest's `expect`. Vitest and
// chai are resident under the hot runtime, and `expect.extend` writes to objects they
// share for the worker's life: chai's Assertion.prototype (`expect(x).toBeX()`), the
// Jest matchers object (`this` in other matchers, soft assertions) and the asymmetric
// matchers object every file's `expect` copies (`expect.toBeX()`).
// `expect.addEqualityTesters` appends to a shared list. Without a reset, a matcher one
// file added passed in a later file that never added it (#808). Jest and per-file
// isolation give each file only what its setup files add.
import { types } from "node:util";
import { addCompileStep } from "./compile-steps.mjs";

const JEST_MATCHERS = Symbol.for("$$jest-matchers-object");
const ASYMMETRIC_MATCHERS = Symbol.for("asymmetric-matchers-object");

/** The shared objects `expect.extend` writes to, found from one `expect`. */
function targets(expect) {
  const jest = globalThis[JEST_MATCHERS];
  return {
    objects: [
      // expect.toBeX() and expect.not.toBeX(): Vitest's exported `expect` is one object
      // for the worker.
      expect,
      expect.not,
      Object.getPrototypeOf(expect(null)),
      jest?.matchers,
      globalThis[ASYMMETRIC_MATCHERS],
    ].filter(
      (target) => target !== null && (typeof target === "object" || typeof target === "function"),
    ),
    testers: Array.isArray(jest?.customEqualityTesters) ? jest.customEqualityTesters : null,
  };
}

const descriptors = (target) =>
  new Map(
    Reflect.ownKeys(target).map((key) => [key, Object.getOwnPropertyDescriptor(target, key)]),
  );

const sameDescriptor = (left, right) =>
  left !== undefined &&
  right !== undefined &&
  ["value", "get", "set", "writable", "enumerable", "configurable"].every((field) =>
    Object.is(left[field], right[field]),
  );

/** What the shared objects hold now: the state each later file starts from. */
export function captureMatchers(expect) {
  const { objects, testers } = targets(expect);
  return {
    objects: objects.map((target) => ({ target, baseline: descriptors(target) })),
    testers: testers && { list: testers, baseline: [...testers] },
  };
}

// A package with no `type` may hold an ES module, which Node finds out by compiling it. This
// matches every one of them, and CommonJS that has either word; the result tells them apart.
const MAYBE_ESM = /\b(?:import|export)\b/;
// An ES module that chooses what `require()` returns, so the result is not its namespace.
const NAMES_ITS_EXPORTS = /\bas\s*["']module\.exports["']/;

/**
 * Keeps, in `snapshot`, what a module that stays loaded for the worker's life adds while
 * it runs: it never runs again to add it back, so removing it would leave every later file
 * without it. Those are the resident packages (a React Native Testing Library copy outside
 * the project root extends `expect` from its entry) and an ES module reached through
 * `require()`, which Node's ESM registry holds. Node compiles both through `_compile`.
 */
export function keepResidentMatchers(snapshot, isResident) {
  let running = false;
  addCompileStep(
    (compile) =>
      function (content, filename, format, ...rest) {
        const stays = format === "module" || isResident(filename);
        const mayStay = format == null && typeof content === "string" && MAYBE_ESM.test(content);
        if (running || !(stays || mayStay))
          return compile.call(this, content, filename, format, ...rest);
        const before = snapshot.objects.map(({ target }) => descriptors(target));
        const testers = new Set(snapshot.testers?.list);
        // A module that only may stay leaves the ones it requires to be judged themselves.
        running = stays;
        try {
          return compile.call(this, content, filename, format, ...rest);
        } finally {
          running = false;
          if (
            stays ||
            types.isModuleNamespaceObject(this.exports) ||
            NAMES_ITS_EXPORTS.test(content)
          )
            keepAdded(snapshot, before, testers);
        }
      },
  );
}

/** Adds to `snapshot` what changed since `before` and `testers` were read. */
function keepAdded(snapshot, before, testers) {
  for (const [index, { target, baseline }] of snapshot.objects.entries()) {
    for (const [key, descriptor] of descriptors(target)) {
      if (!sameDescriptor(before[index].get(key), descriptor)) baseline.set(key, descriptor);
    }
  }
  const { list = [], baseline } = snapshot.testers ?? {};
  for (const tester of list) {
    if (!testers.has(tester) && !baseline.includes(tester)) baseline.push(tester);
  }
}

/** Removes what files added since the capture, and puts back what they replaced. */
export function restoreMatchers(snapshot) {
  for (const { target, baseline } of snapshot.objects) {
    for (const key of Reflect.ownKeys(target)) {
      if (!baseline.has(key)) delete target[key];
    }
    for (const [key, descriptor] of baseline) {
      if (!sameDescriptor(Object.getOwnPropertyDescriptor(target, key), descriptor)) {
        Object.defineProperty(target, key, descriptor);
      }
    }
  }
  if (snapshot.testers) snapshot.testers.list.splice(0, Infinity, ...snapshot.testers.baseline);
}

/** The first difference from the capture, or null. */
export function matcherDifference(snapshot) {
  for (const { target, baseline } of snapshot.objects) {
    for (const key of Reflect.ownKeys(target)) {
      if (!baseline.has(key)) return `a matcher added since the worker started: ${String(key)}`;
    }
    for (const [key, descriptor] of baseline) {
      if (!sameDescriptor(Object.getOwnPropertyDescriptor(target, key), descriptor)) {
        return `a matcher replaced since the worker started: ${String(key)}`;
      }
    }
  }
  const testers = snapshot.testers;
  if (
    testers &&
    (testers.list.length !== testers.baseline.length ||
      testers.list.some((tester, index) => tester !== testers.baseline[index]))
  ) {
    return "equality testers added since the worker started";
  }
  return null;
}
