import fs from "node:fs";
import type { Preset } from "../types.js";
import { vi } from "vitest";
import { hosts } from "../mocks/host-classes.js";
import { createRequire, Module } from "node:module";
import path from "node:path";
import { VitestNativeError } from "../errors.mjs";
import { builtInPreset } from "./built-in.js";
import { libraryMockModule, underNativeEngine, workerRoot } from "./library-mock.js";
import { nodeRealpath } from "../native/installed-realpath.mjs";
import { libraryMockUsable, reanimatedDir, type LibraryMock } from "../preset-map.js";

// Under the native engine the module is reanimated's own test mock
// (`react-native-reanimated/mock`), as a Jest suite gets it with
// `jest.mock('react-native-reanimated', () => require('react-native-reanimated/mock'))`:
// its whole API, current with the installed version, over the real package in its JS
// implementation. It loads because the engine applies reanimated's own Jest resolver
// (native/jest-resolvers.mjs), which reanimated ships from 4.7 and worklets from 0.9;
// with an older one installed, and under the mock engine, which has no real React
// Native for the real package to run on, the module below serves.

/**
 * Whether reanimated's own mock can run: it loads the real package, whose JS
 * implementation loads only through reanimated's and worklets' Jest resolvers
 * (reanimated 4.7, worklets 0.9). Before those, the real package's `.native`
 * initializers throw, and the module below serves instead, as under the mock engine.
 */
const REANIMATED_MOCK: LibraryMock = {
  pkg: "react-native-reanimated",
  entry: "mock",
  file: "lib/module/mock.js",
  // mock.js spreads mock-svg's names over the core mock.
  alsoFiles: ["lib/module/mock-svg.js"],
  // Its JS implementation loads only through reanimated's and worklets' Jest resolvers,
  // over worklets' own mock (preset-map.ts, libraryMockUsable).
  available: (_dir, root) => libraryMockUsable(root),
  // Reanimated's mock (4.7.1, and its main branch in October 2026) answers `interpolate`,
  // `interpolateColor` and `clamp` with a no-op, so every interpolated style is
  // `undefined`; its `useAnimatedScrollHandler` and `useComposedEventHandler` never run
  // their handlers; and what its value hooks give lacks Reanimated 4's shared value shape
  // (no modify() or listeners, which Gesture Handler 3 adds to one given as gesture
  // config; `{ value: 0 }` from the offsets and the timestamp; numbers for the keyboard).
  // Those names are replaced only while the mock's still behave so (mockCorrections): the
  // helpers by reanimated's own (ownHelpers), the rest by ones that work (scrollHandlers,
  // sharedValue). The names that give shared values are replaced together, once one gives a
  // value that does not work.
  // Under the native engine, beside the mock its library registry serves.
  extend: (mock, dir, { React }) => mockCorrections(React, mock, dir, true),
};

type Fn = (...args: any[]) => any;
type Helpers = Partial<Record<"interpolate" | "clamp" | "interpolateColor", Fn>>;

/** Whether `probe` returns `undefined` (a no-op), without throwing. */
function returnsNothing(probe: () => unknown): boolean {
  try {
    return probe() === undefined;
  } catch {
    return false;
  }
}

/**
 * `probe()`, with console.error silent while it runs. The probes call a mock's hooks
 * outside a render, where a hook that needs React logs "Invalid hook call" before it
 * throws; that is how a working hook is told apart, not something to report.
 */
function quietly<T>(probe: () => T): T {
  const error = console.error;
  console.error = () => {};
  try {
    return probe();
  } finally {
    console.error = error;
  }
}

/**
 * A scroll event as a scroll view's `onScroll` receives it, named as reanimated names
 * the events its handlers dispatch on (`eventName` ending in "onScroll").
 */
const PROBE_SCROLL_EVENT = {
  eventName: "onScroll",
  nativeEvent: {
    eventName: "onScroll",
    contentOffset: { x: 0, y: 0 },
    contentInset: { top: 0, left: 0, bottom: 0, right: 0 },
    contentSize: { width: 0, height: 0 },
    layoutMeasurement: { width: 0, height: 0 },
    zoomScale: 1,
  },
};

/** Whether an event handler built by `build` from a handler never calls it. */
function neverCalls(build: (handler: () => void) => unknown): boolean {
  return quietly(() => {
    try {
      let called = false;
      const built = build(() => {
        called = true;
      });
      // Outside a render: a hook that needs React throws, and is taken as working.
      if (typeof built === "function") built(PROBE_SCROLL_EVENT);
      return !called;
    } catch {
      return false;
    }
  });
}

/** The methods a Reanimated 4 shared value has, besides `value`. */
const SHARED_VALUE_METHODS = ["get", "set", "modify", "addListener", "removeListener"] as const;

/**
 * Whether `value` has Reanimated 4's shared value shape: the `_isReanimatedSharedValue`
 * mark its `isSharedValue()` checks (Gesture Handler 3 checks it on gesture config), a
 * `value`, and get/set/modify/addListener/removeListener.
 */
export function isSharedValueShaped(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false;
  const shared = value as Record<string, unknown>;
  return (
    shared._isReanimatedSharedValue === true &&
    "value" in shared &&
    SHARED_VALUE_METHODS.every((name) => typeof shared[name] === "function")
  );
}

/**
 * Whether `value` is a shared value that works: its shape, and a listener that hears a
 * write. Reanimated 4.8's mock gives the whole shape with an `addListener` that does
 * nothing, so a derived value over one never changed.
 */
function isWorkingSharedValue(value: unknown): boolean {
  if (!isSharedValueShaped(value)) return false;
  const shared = value as SharedValue;
  const id = "vitest-native probe";
  try {
    const before = shared.value;
    let heard = false;
    shared.addListener(id, () => {
      heard = true;
    });
    shared.value = typeof before === "number" ? before + 1 : {};
    shared.removeListener(id);
    shared.value = before;
    return heard;
  } catch {
    return false;
  }
}

/** What a probe answers when the call throws: a hook that needs a render, taken as working. */
const NEEDS_RENDER = Symbol("needs a render");

/** What `call` returns outside a render, or NEEDS_RENDER when it throws. */
function probeHook(call: () => unknown): unknown {
  return quietly(() => {
    try {
      return call();
    } catch {
      return NEEDS_RENDER;
    }
  });
}

/**
 * A shared value with Reanimated 4's API: `.value` and `get()`, `set(value | updater)`,
 * `modify(modifier?, forceUpdate = true)` (the value becomes the modifier's result),
 * `addListener(id, listener)` / `removeListener(id)`, each listener called with the new
 * value on every write, and the `_isReanimatedSharedValue` mark. A read (`.value` or
 * `get()`) is recorded while a derived value's updater runs (derivedValue).
 */
export function sharedValue<T>(init: T) {
  let current = init;
  const listeners = new Map<unknown, (value: T) => void>();
  const notify = () => {
    // A snapshot: a listener that re-subscribes (derivedValue) is not called again.
    for (const listener of Array.from(listeners.values())) listener(current);
  };
  const shared = {
    _isReanimatedSharedValue: true as const,
    get value(): T {
      derivedReads?.add(shared);
      return current;
    },
    set value(next: T) {
      current = next;
      notify();
    },
    get: (): T => {
      derivedReads?.add(shared);
      return current;
    },
    set(next: T | ((value: T) => T)) {
      current = typeof next === "function" ? (next as (value: T) => T)(current) : next;
      notify();
    },
    modify(modifier?: (value: T) => T, forceUpdate = true) {
      if (modifier) current = modifier(current);
      if (forceUpdate !== false) notify();
    },
    addListener(id: unknown, listener: (value: T) => void) {
      listeners.set(id, listener);
    },
    removeListener(id: unknown) {
      listeners.delete(id);
    },
  };
  sharedValueResets.set(shared, () => {
    current = init;
    listeners.clear();
  });
  return shared;
}

const sharedValueResets = new WeakMap<object, () => void>();

/** Returns a value sharedValue() made to what it started from, without its listeners. */
export function resetSharedValue(shared: object): void {
  sharedValueResets.get(shared)?.();
}

type SharedValue = ReturnType<typeof sharedValue<unknown>>;

/** What useSharedValue starts from: an initial value given as a function is called for it. */
const initialValue = (init: unknown) => (typeof init === "function" ? init() : init);

/** The shared values read while a derived value's updater runs, or null outside one. */
let derivedReads: Set<SharedValue> | null = null;

/**
 * Reanimated's useDerivedValue: a shared value holding what `updater` returns, recomputed
 * whenever a shared value the updater read changes, without a render. Reanimated starts a
 * mapper over the updater's inputs and runs it on every change of one (at once under
 * Jest, src/mappers.ts maybeRequestUpdates); here the inputs are the shared values the
 * last run read, so it needs no Babel plugin. It also recomputes on every render, as the
 * mock's does, so a value the updater takes from props is current, and once more on
 * mount, as Reanimated's mapper runs when it starts. Listeners hear a changed result, and
 * the subscriptions end when the component unmounts.
 */
export function derivedValue(React: typeof import("react"), updater: () => unknown): SharedValue {
  // Outside a render, which the mock allows, a new one each call, with no component to
  // unmount; in one, kept per component (perComponent).
  const rendering = useRefOrNull<DerivedState>(React);
  const state = rendering?.current ?? derivedState(updater);
  if (rendering && rendering.current === null) rendering.current = state;
  state.updater = updater;
  // A render follows nothing: React may discard it (a Suspense throw, an error boundary,
  // an abandoned concurrent render), and no effect would then stop what it started. Its
  // reads are followed once it commits, as Reanimated starts its mapper in an effect.
  state.run(rendering === null);
  if (rendering) {
    React.useEffect(() => {
      state.followRendered();
    });
    // Run again on mount, as Reanimated's mapper runs when it starts (a StrictMode
    // remount stops it first).
    React.useEffect(() => {
      state.started = true;
      state.run();
      return () => state.stop();
    }, [state]);
  }
  return state.derived;
}

type DerivedState = ReturnType<typeof derivedState>;

function derivedState(updater: () => unknown) {
  const held = {
    derived: sharedValue<unknown>(undefined),
    updater,
    inputs: new Set<SharedValue>(),
    /** What the last render read, followed when it commits (followRendered). */
    rendered: null as Set<SharedValue> | null,
    /** Between the mount effect and unmount. */
    started: false,
    /** Whether the updater is running: a write it makes to its own input waits. */
    running: false,
    ran: false,
    last: undefined as unknown,
    run(follow = true) {
      // An updater that writes a value it reads does not run again inside itself. This
      // guard is per derived value, unlike Reanimated's: its mapperRun returns while any
      // mapper is processing and runs one topological pass, so here the final values
      // are the same but a chain runs nested rather than in that order. And Reanimated
      // keeps a self-written mapper dirty, to rerun on the next pass that ANY mapper
      // input's write starts; here it reruns only on the next write to its own inputs.
      if (held.running) return;
      held.running = true;
      const outer = derivedReads;
      const read = new Set<SharedValue>();
      derivedReads = read;
      let next: unknown;
      try {
        next = held.updater();
      } finally {
        derivedReads = outer;
        held.running = false;
      }
      read.delete(held.derived);
      if (follow) held.follow(read);
      else held.rendered = read;
      if (!held.ran || !Object.is(held.last, next)) {
        held.ran = true;
        held.last = next;
        held.derived.value = next;
      }
    },
    /** Listen to `read`, and to nothing else. */
    follow(read: Set<SharedValue>) {
      for (const input of held.inputs) if (!read.has(input)) input.removeListener(held);
      for (const input of read)
        if (!held.inputs.has(input)) input.addListener(held, () => held.run());
      held.inputs = read;
    },
    /**
     * After a commit: follow what its render read. On an update that reads an input not
     * followed before, run again, as Reanimated restarts a mapper whose closure changed:
     * a child's effects run before this one, and a write they made to that input in this
     * commit was not heard. The first commit's run is the mount effect's.
     */
    followRendered() {
      const rendered = held.rendered;
      held.rendered = null;
      if (!rendered) return;
      const added = [...rendered].some((input) => !held.inputs.has(input));
      held.follow(rendered);
      if (held.started && added) held.run();
    },
    stop() {
      held.started = false;
      for (const input of held.inputs) input.removeListener(held);
      held.inputs.clear();
    },
  };
  return held;
}

/**
 * `create()` once per component, as Reanimated's hooks keep their shared values: a
 * listener added on one render (Gesture Handler's, on a gesture's `enabled`) hears a
 * write made through a later render's value. Outside a render, which the mock allows, a
 * new one each call.
 */
function perComponent<T>(React: typeof import("react"), create: () => T): T {
  const held = useRefOrNull<T>(React);
  if (held === null) return create();
  if (held.current === null) held.current = create();
  return held.current;
}

/**
 * Reanimated's mock, with the names it answers with a no-op replaced (see
 * REANIMATED_MOCK). Exported for its tests.
 */
export function mockCorrections(
  React: typeof import("react"),
  ...rest: [
    mock: Record<string, any>,
    dir: string,
    fromRegistry?: boolean,
    helpers?: Helpers,
    real?: Record<string, any> | null,
  ]
): Record<string, any> {
  return outsideRender(React, () => corrections(React, ...rest));
}

/**
 * `run()` with no render in progress, as React's private dispatcher tells it. A module
 * first required inside a component is corrected during that render, where a hook the
 * probes call would become one of the component's own, on its first render only.
 */
function outsideRender<T>(React: typeof import("react"), run: () => T): T {
  const internals = (React as Record<string, any>)
    .__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  if (internals == null || typeof internals !== "object" || !("H" in internals)) return run();
  const dispatcher = internals.H;
  internals.H = null;
  try {
    return run();
  } finally {
    internals.H = dispatcher;
  }
}

function corrections(
  React: typeof import("react"),
  mock: Record<string, any>,
  dir: string,
  fromRegistry = false,
  helpers: Helpers = ownHelpers(dir, fromRegistry),
  real: Record<string, any> | null = ownIndex(dir, fromRegistry),
): Record<string, any> {
  const probes: Record<keyof Helpers, (f: Fn) => unknown> = {
    interpolate: (f) => f(5, [0, 10], [0, 100]),
    clamp: (f) => f(5, 0, 3),
    interpolateColor: (f) => f(0, [0, 1], ["#ff0000", "#0000ff"]),
  };
  const fixHelpers = (target: Record<string, any> | undefined) => {
    const fixed: Record<string, Fn> = {};
    for (const name of Object.keys(probes) as (keyof Helpers)[]) {
      const own = helpers[name];
      const current = target?.[name];
      if (own && typeof current === "function" && returnsNothing(() => probes[name](current))) {
        fixed[name] = own;
      }
    }
    return fixed;
  };
  const handlers = scrollHandlers(React, mock.useSharedValue);
  const fixed: Record<string, any> = { ...fixHelpers(mock) };
  const scrollFixed = neverCalls((h) => mock.useAnimatedScrollHandler?.({ onScroll: h }));
  if (scrollFixed) fixed.useAnimatedScrollHandler = handlers.useAnimatedScrollHandler;
  // Probed with a plain function. Reanimated composes the handlers its own hooks build
  // (workletEventHandler); a mock that composed only those would read as a no-op here and
  // be replaced by one that also runs plain functions, which is a superset.
  if (neverCalls((h) => mock.useComposedEventHandler?.([h]))) {
    fixed.useComposedEventHandler = handlers.useComposedEventHandler;
  }
  const gives = (name: string, call: (hook: Fn) => unknown) => {
    const hook = mock[name];
    return typeof hook === "function" ? probeHook(() => call(hook)) : undefined;
  };
  // Every hook that gives a shared value, and makeMutable, probed outside a render: all
  // are replaced as soon as one gives a value that does not work (isWorkingSharedValue).
  // Together, because a derived value follows only values that record their reads
  // (sharedValue), and because a hook that needs a render tells nothing here: from 4.8
  // the mock's useSharedValue, scroll offsets and timestamp use React's useState.
  // 4.7.1's mock gives shared values without modify() or listeners, a derived value
  // without the mark, `{ value: 0 }` for the offsets and the timestamp, plain numbers for
  // the keyboard, a sensor without get(), and makeMutable's argument itself (#351:
  // "first.get is not a function"). 4.8's shared and derived values have the whole shape,
  // with listeners never called.
  const valuesOf: Record<string, (hook: Fn) => unknown[]> = {
    useSharedValue: (hook) => [hook(0)],
    makeMutable: (hook) => [hook(0)],
    useDerivedValue: (hook) => [hook(() => 0)],
    useScrollOffset: (hook) => [hook(null)],
    useScrollViewOffset: (hook) => [hook(null)],
    useTimestamp: (hook) => [hook()],
    useAnimatedKeyboard: (hook) => {
      const keyboard = hook();
      return [keyboard?.height, keyboard?.state];
    },
    useAnimatedSensor: (hook) => [hook(0)?.sensor],
  };
  const broken = Object.entries(valuesOf).some(([name, call]) => {
    if (typeof mock[name] !== "function") return false;
    const given = gives(name, call);
    return given !== NEEDS_RENDER && !(given as unknown[]).every(isWorkingSharedValue);
  });
  if (broken) {
    const offset = (_ref: unknown, provided?: SharedValue) =>
      perComponent(React, () => provided ?? sharedValue<unknown>(0));
    const working: Record<string, Fn> = {
      useSharedValue: (init: unknown) => perComponent(React, () => sharedValue(initialValue(init))),
      makeMutable: (init: unknown) => sharedValue(init),
      useDerivedValue: (updater: () => unknown) => derivedValue(React, updater),
      useScrollOffset: offset,
      useScrollViewOffset: offset,
      useTimestamp: () => perComponent(React, () => sharedValue(0)),
      // The mock's own hooks are called on every render, as they may call React's.
      // height 0 and state 0 (KeyboardState.UNKNOWN), as the mock's numbers are.
      useAnimatedKeyboard: (...args: unknown[]) => {
        const given = mock.useAnimatedKeyboard(...args);
        return perComponent(React, () => ({
          ...given,
          height: sharedValue(0),
          state: sharedValue(0),
        }));
      },
      // The mock's own reading (x, y, z, interfaceOrientation …), as the value.
      useAnimatedSensor: (...args: unknown[]) => {
        const given = mock.useAnimatedSensor(...args) ?? {};
        return perComponent(React, () => ({
          ...given,
          sensor: sharedValue(given.sensor?.value ?? given.sensor),
        }));
      },
    };
    for (const [name, hook] of Object.entries(working)) {
      if (typeof mock[name] === "function") fixed[name] = hook;
    }
  }
  // Layout animations and Keyframe: the mock gives one shared object per builder, with
  // its methods returning itself, so `new FadeIn()`, `instanceof FadeIn` and a class that
  // extends a builder fail. Reanimated's own classes, from the index the mock itself
  // imports, wherever a real export is a builder class (BaseAnimationBuilder or a class
  // that extends it; Keyframe by name) and the mock serves something else (#696).
  if (real) {
    const base = real.BaseAnimationBuilder;
    for (const [name, own] of Object.entries(real)) {
      const builder =
        typeof own === "function" &&
        (own === base ||
          (typeof base === "function" && own.prototype instanceof base) ||
          name === "Keyframe");
      if (builder && name in mock && mock[name] !== own) fixed[name] = own;
    }
  }
  // useAnimatedRef: the mock's is `{ current }`; Reanimated's is a function ref (React
  // calls it with the node, and with null on unmount) with `current`, `observe` and
  // `getTag`, kept per component (#696).
  if (
    typeof mock.useAnimatedRef === "function" &&
    typeof gives("useAnimatedRef", (hook) => hook()) === "object"
  ) {
    fixed.useAnimatedRef = () =>
      perComponent(React, () => {
        const ref: any = (node?: unknown) => {
          if (node !== undefined) ref.current = node;
          return ref.current;
        };
        ref.current = null;
        ref.observe = () => () => {};
        ref.getTag = () => null;
        return ref;
      });
  }
  // Worklet runtimes, while the mock's are no-ops: createWorkletRuntime gives a runtime
  // (its name and an id, as Reanimated's WorkletRuntime has), and runOnRuntime gives the
  // function to call, which runs the worklet, as the mock's runOnUI does (#696).
  const runtime = gives("createWorkletRuntime", (hook) => hook({ name: "probe" })) as any;
  if (typeof mock.createWorkletRuntime === "function" && typeof runtime?.runtimeId !== "number") {
    let next = 1;
    fixed.createWorkletRuntime = (config?: string | { name?: string }) => ({
      name: (typeof config === "string" ? config : config?.name) ?? "",
      runtimeId: next++,
    });
  }
  if (
    typeof mock.runOnRuntime === "function" &&
    typeof gives("runOnRuntime", (hook) => hook({}, () => {})) !== "function"
  ) {
    fixed.runOnRuntime =
      (_runtime: unknown, worklet: Fn) =>
      (...args: unknown[]) =>
        worklet(...args);
  }
  // Reanimated's setUpTests() registers its own toHaveAnimatedStyle and
  // toHaveAnimatedProps on the global `expect` (or on Jest's `expect` package when there
  // is none). Theirs read props only Reanimated's real components set, which this mock's
  // components do not, so after the call every animated-style assertion failed. The engine
  // registers working equivalents itself. setUpTests() still runs, for the frame time it
  // sets for advanceAnimationByFrame, but against an `expect` whose extend does nothing.
  if (typeof mock.setUpTests === "function") {
    const own = mock.setUpTests as Fn;
    fixed.setUpTests = (...args: unknown[]) => {
      const global = globalThis as Record<string, unknown>;
      const had = Object.prototype.hasOwnProperty.call(global, "expect");
      const previous = global.expect;
      global.expect = { extend() {} };
      try {
        return own(...args);
      } finally {
        if (had) global.expect = previous;
        else delete global.expect;
      }
    };
  }
  const defaults: Record<string, any> = { ...mock.default, ...fixHelpers(mock.default) };
  // The scroll views pass a handler's drag and momentum handlers on (withScrollEvents).
  if (scrollFixed) {
    for (const name of ["ScrollView", "FlatList"]) {
      if (defaults[name]) defaults[name] = withScrollEvents(React, defaults[name]);
    }
  }
  return { ...mock, ...fixed, default: defaults };
}

/**
 * Loads one of reanimated's own files by path as Node loads any module (through the
 * engine's transform, under the native engine), but not into the module cache, and
 * with `stubbed` requests of that file answered by `stub`. interpolateColor.js before
 * 4.5 imports reanimated's core and `useSharedValue` for `useInterpolateConfig` alone,
 * and loading those initializes reanimated, which fails ("Native part of Reanimated
 * doesn't seem to be initialized") and leaves its globals set.
 */
function loadOwnFile(file: string, stubbed: RegExp, stub: object): Record<string, any> {
  const mod = new Module(file);
  mod.filename = file;
  mod.paths = (Module as any)._nodeModulePaths(path.dirname(file));
  mod.require = function (this: Module, request: string) {
    return stubbed.test(request) ? stub : Module.prototype.require.call(this, request);
  } as Module["require"];
  (Module as any)._extensions[".js"](mod, file);
  mod.loaded = true;
  return mod.exports;
}

/** `load()`, or null when it throws: a package the project may not have. */
function optional<T>(load: () => T): T | null {
  try {
    return load();
  } catch {
    return null;
  }
}

/** The Babel a project compiles with: its `@babel/core` and the CommonJS modules plugin. */
type ProjectBabel = {
  transformSync: (code: string, options: object) => { code?: string | null } | null;
  version: string;
  plugin: unknown;
};

/**
 * The project's `@babel/core` and `@babel/plugin-transform-modules-commonjs`, or null when
 * either is missing. A React Native app has both through `@react-native/babel-preset` (or
 * `babel-preset-expo`); an isolated install (pnpm, bun) puts the plugin beside the preset
 * rather than at the project root, so it is looked for there too.
 */
function projectBabel(root: string): ProjectBabel | null {
  const fromRoot = createRequire(path.join(root, "package.json"));
  const core = optional(() => fromRoot("@babel/core"));
  if (!core) return null;
  const places = [
    fromRoot,
    ...["@react-native/babel-preset", "babel-preset-expo"].flatMap((preset) => {
      const manifest = optional(() => fromRoot.resolve(`${preset}/package.json`));
      return manifest ? [createRequire(manifest)] : [];
    }),
  ];
  for (const from of places) {
    const plugin = optional(() => from("@babel/plugin-transform-modules-commonjs"));
    if (plugin) return { transformSync: core.transformSync, version: core.version, plugin };
  }
  return null;
}

/** Compiled sources, by file, reanimated version and Babel version: the same in every file. */
const compiledSources = new Map<string, string>();

/**
 * Loads one of reanimated's ES module files, and the files it imports, as CommonJS the
 * project's Babel compiles (projectBabel). For the mock engine, which runs no transform:
 * interpolateColor.js reaches React Native's `Platform` (common/constants/platform.js),
 * and an ES module's `import` of React Native goes to its Flow source, which Node cannot
 * run (#857). Compiled to CommonJS, it is a `require`, which the mock engine answers with
 * its React Native as it does every other. Each load has its own module cache, outside
 * Node's, so a file imported twice runs once. Throws when the project has no Babel.
 */
export function loadCompiledGraph(
  dir: string,
  entry: string,
  babelRoot: string,
): Record<string, any> {
  const babel = projectBabel(babelRoot);
  if (!babel) {
    throw new VitestNativeError(
      "PRESET_UNAVAILABLE",
      `no @babel/core and @babel/plugin-transform-modules-commonjs resolve from ${babelRoot}`,
    );
  }
  // Read, not required: under the native engine nothing of reanimated's loads through Node.
  const { version } = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  const loaded = new Map<string, Module>();
  const compiled = (file: string) => {
    const key = `${file}\0${version}\0${babel.version}`;
    let code = compiledSources.get(key);
    if (code === undefined) {
      code =
        babel.transformSync(fs.readFileSync(file, "utf8"), {
          filename: file,
          babelrc: false,
          configFile: false,
          sourceType: "module",
          plugins: [babel.plugin],
        })?.code ?? "";
      compiledSources.set(key, code);
    }
    return code;
  };
  const load = (file: string): Record<string, any> => {
    const known = loaded.get(file);
    if (known) return known.exports;
    const mod = new Module(file);
    mod.filename = file;
    mod.paths = (Module as any)._nodeModulePaths(path.dirname(file));
    mod.require = function (this: Module, request: string) {
      if (request.startsWith(".")) return load(path.resolve(path.dirname(file), request));
      return Module.prototype.require.call(this, request);
    } as Module["require"];
    loaded.set(file, mod);
    (mod as unknown as { _compile: (code: string, file: string) => void })._compile(
      compiled(file),
      file,
    );
    mod.loaded = true;
    return mod.exports;
  };
  return load(path.join(dir, entry));
}

/**
 * The stand-in for a helper of reanimated's (`interpolateColor`, `clamp`) that did not
 * load from `installedDir`: it throws, saying why and what to do.
 */
function unavailableHelper(name: string, installedDir: string | null): () => never {
  return () => {
    throw new VitestNativeError(
      "PRESET_UNAVAILABLE",
      `reanimated's ${name} did not load from ${installedDir ?? "react-native-reanimated (not installed)"}. ` +
        (underNativeEngine()
          ? "Its file is missing or failed to load; please report this with your reanimated version."
          : "The mock engine runs no transform, and its file needs one: it imports React " +
            "Native, which the engine compiles it against with the project's @babel/core and " +
            "@babel/plugin-transform-modules-commonjs. Install them, or use the native " +
            "engine (engine: 'native'). Before reanimated 4.5 its imports have no file " +
            "extension, and it does not load under the mock engine."),
    );
  };
}

/** The file of reanimated's interpolateColor, which reaches React Native. */
const COLOR_FILE = "lib/module/interpolateColor.js";

/** What interpolateColor.js's core imports become (see loadOwnFile). */
const NOT_LOADED = new Proxy(
  {},
  {
    get: (_target, name) =>
      name === "__esModule"
        ? true
        : () => {
            throw new VitestNativeError(
              "PRESET_UNAVAILABLE",
              `reanimated's ${String(name)} is not available to interpolateColor here.`,
            );
          },
  },
);

/**
 * Reanimated's own `interpolate`, `clamp` and `interpolateColor`, loaded from the
 * installed package's files (by name, the preset answers): plain functions, which
 * reanimated also runs on the JS thread. A file that does not load is left out, and
 * its names keep what the module had. Under the native engine both load from 3.17 on.
 * Under the mock engine, which runs no transform, Node cannot load interpolateColor.js
 * (it imports React Native's Flow source) nor, before 4.5, interpolation.js (its imports
 * have no file extension). From 4.5 on, interpolateColor.js is compiled with the
 * project's Babel (loadCompiledGraph), and stays out where the project has none.
 */
export function ownHelpers(dir: string, fromRegistry = false, babelRoot = workerRoot()): Helpers {
  const helpers: Helpers = {};
  // Beside reanimated's own mock the files are already modules of its graph, which the
  // library registry holds: a require by path is served from there, at no Node load.
  const required = createRequire(path.join(dir, "package.json"));
  const files: Record<string, (keyof Helpers)[]> = {
    "lib/module/interpolation.js": ["interpolate", "clamp"],
    "lib/module/interpolateColor.js": ["interpolateColor"],
  };
  for (const [file, names] of Object.entries(files)) {
    // The registry holds the files the package's react-native field leads to (src/).
    const source = path.join(dir, file.replace(/^lib\/module\//, "src/").replace(/\.js$/, ".ts"));
    const own = () =>
      loadOwnFile(path.join(dir, file), /^\.\/(core|hook\/useSharedValue)(\.js)?$/, NOT_LOADED);
    // Only a file the registry holds: required by path otherwise, it would load a second
    // copy of reanimated's source through Node.
    const loaded =
      (fromRegistry && registryHolds(source) ? loadOrNull(() => required(source)) : null) ??
      loadOrNull(own);
    for (const name of names) {
      if (typeof loaded?.[name] === "function") helpers[name] = loaded[name];
    }
    // Under the mock engine interpolateColor.js reaches React Native, which Node cannot
    // load (#857): it is compiled with the project's Babel when it is first called, so a
    // project that never calls it pays nothing (about 140 ms for Babel and its 34 files).
    if (!loaded && file === COLOR_FILE && !underNativeEngine()) {
      let graph: Record<string, any> | null | undefined;
      for (const name of names) {
        helpers[name] = (...args: unknown[]) => {
          // Loaded once: a failure (no Babel) is kept too, not looked for again each call.
          if (graph === undefined)
            graph = loadOrNull(() => loadCompiledGraph(dir, file, babelRoot));
          const helper = graph?.[name];
          return typeof helper === "function" ? helper(...args) : unavailableHelper(name, dir)();
        };
      }
    }
  }
  return helpers;
}

type Handler = (event: any, context?: Record<string, unknown>) => void;
type ScrollHandlers = {
  onScroll?: Handler;
  onBeginDrag?: Handler;
  onEndDrag?: Handler;
  onMomentumBegin?: Handler;
  onMomentumEnd?: Handler;
};

/** A built scroll handler's handlers for the scroll view props other than `onScroll`. */
const SCROLL_EVENTS = Symbol.for("vitest-native.reanimated.scrollEvents");
const EVENT_PROPS: Record<string, keyof ScrollHandlers> = {
  onScrollBeginDrag: "onBeginDrag",
  onScrollEndDrag: "onEndDrag",
  onMomentumScrollBegin: "onMomentumBegin",
  onMomentumScrollEnd: "onMomentumEnd",
};

/**
 * React's `useRef` in a render, or null outside one, as Reanimated's own mock answers
 * there (#747). Reads React 19's hook dispatcher rather than catching: null before any
 * render, or the context-only dispatcher (`useRef === useState`, all throwing "Invalid
 * hook call") between renders. Otherwise `useRef` runs, and any error it throws propagates.
 */
function useRefOrNull<T>(React: typeof import("react")): { current: T | null } | null {
  const internals = (React as Record<string, any>)
    .__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  if (internals != null && typeof internals === "object" && "H" in internals) {
    const dispatcher = internals.H;
    if (dispatcher === null) return null;
    if (typeof dispatcher.useRef === "function" && dispatcher.useRef === dispatcher.useState) {
      return null;
    }
  }
  return React.useRef<T | null>(null);
}

/** Whether the library registry holds `file` (native/registry.mjs, through the dispatcher). */
function registryHolds(file: string): boolean {
  const dispatch = (globalThis as Record<symbol, any>)[Symbol.for("vitest-native.node-dispatch")];
  return dispatch?.channel("registry").libraryHolds?.(file) === true;
}

/**
 * Reanimated's own index, which its mock imports (`from './index'`): the module the mock
 * loaded, from the library registry that holds it beside the mock, or from Node's cache
 * where the index loaded through Node (per-file module loading). Never a second copy:
 * null where neither holds it (unit tests), and the corrections that need it stay off.
 */
function ownIndex(dir: string, fromRegistry: boolean): Record<string, any> | null {
  if (!fromRegistry) return null;
  const index = path.join(dir, "src/index.ts");
  const required = createRequire(path.join(dir, "package.json"));
  // Without the library registry (per-file module loading), Node loaded the index for
  // the mock already: its cached module, under Node's real-path spelling, is the same one.
  const real = loadOrNull(() => ({ path: nodeRealpath(index) }))?.path ?? index;
  if (!registryHolds(index) && !required.cache[real] && !required.cache[index]) return null;
  return loadOrNull(() => required(index));
}

/** What `load` returns, or null when it throws: not this version's layout, or not loadable here. */
function loadOrNull(load: () => Record<string, any>): Record<string, any> | null {
  try {
    return load();
  } catch {
    return null;
  }
}

/**
 * A scroll view that, given a scroll handler as `onScroll`, also passes it the view's
 * drag and momentum events, as reanimated's animated scroll views do (they subscribe
 * a handler to every event it handles). A prop the test gives itself still runs.
 */
function withScrollEvents(React: typeof import("react"), Component: any): any {
  const { asHost } = hosts(React);
  const Wrapped = React.forwardRef((props: any, ref: any) => {
    const events = props.onScroll?.[SCROLL_EVENTS] as Record<string, Fn> | undefined;
    if (!events) return React.createElement(asHost(Component), { ...props, ref });
    const extra: Record<string, Fn> = {};
    for (const [prop, run] of Object.entries(events)) {
      const own = props[prop];
      extra[prop] = (event: unknown) => {
        run(event);
        if (typeof own === "function") own(event);
      };
    }
    return React.createElement(asHost(Component), { ...props, ...extra, ref });
  });
  Wrapped.displayName = Component.displayName ?? Component.name ?? "ScrollView";
  return Wrapped;
}

/**
 * `useAnimatedScrollHandler`, `useComposedEventHandler` and `useScrollOffset` that work.
 * The scroll handler is one function for the life of the component, as reanimated's
 * handler is, and runs the handlers of the latest render. Passed as a scroll view's
 * `onScroll`, it gets each scroll event's payload (`nativeEvent`) and a context object
 * kept between events; a reanimated scroll view (withScrollEvents) passes it the drag
 * and momentum events too, as `onBeginDrag`, `onEndDrag`, `onMomentumBegin` and
 * `onMomentumEnd`. A composed handler passes each event to every handler it was given,
 * and so the drag and momentum events of the scroll handlers among them. The offset
 * hooks return a shared value (`useSharedValue(0)`, kept across renders).
 */
function scrollHandlers(React: typeof import("react"), useSharedValue?: Fn) {
  function useAnimatedScrollHandler(handlers: Handler | ScrollHandlers | undefined) {
    const latest = React.useRef<ScrollHandlers>({});
    latest.current = typeof handlers === "function" ? { onScroll: handlers } : (handlers ?? {});
    const built = React.useRef<any>(null);
    if (!built.current) {
      const context: Record<string, unknown> = {};
      const run = (name: keyof ScrollHandlers) => (event: any) =>
        latest.current[name]?.(event?.nativeEvent ?? event, context);
      // A spy, as the preset's handler was before it ran handlers, whose implementation
      // (vi.fn(impl)) survives a reset.
      const handler: any = vi.fn(run("onScroll"));
      handler[SCROLL_EVENTS] = Object.fromEntries(
        Object.entries(EVENT_PROPS).map(([prop, name]) => [prop, run(name)]),
      );
      built.current = handler;
    }
    return built.current;
  }
  function useComposedEventHandler(handlers: unknown[] | null | undefined) {
    const list = (handlers ?? []).filter((h): h is Fn => typeof h === "function");
    const composed: any = (event: unknown) => {
      for (const handler of list) handler(event);
    };
    const events: Record<string, Fn> = {};
    for (const prop of Object.keys(EVENT_PROPS)) {
      const runs = list.map((h: any) => h[SCROLL_EVENTS]?.[prop]).filter(Boolean) as Fn[];
      if (runs.length > 0) events[prop] = (event) => runs.forEach((run) => run(event));
    }
    if (Object.keys(events).length > 0) composed[SCROLL_EVENTS] = events;
    return composed;
  }
  function useScrollOffset(_ref?: unknown, provided?: unknown) {
    const value = useSharedValue ? useSharedValue(0) : undefined;
    return React.useRef(provided ?? value).current;
  }
  return { useAnimatedScrollHandler, useComposedEventHandler, useScrollOffset };
}

/**
 * Resolve the *active* React Native module — the mock under `engine: 'mock'`
 * (intercepted by the CJS bridge) or real RN under `engine: 'native'` (served by
 * the Node loader hooks). Lets the reanimated mock's `Animated.View` &co. wrap whichever
 * RN component set is live, so the preset is engine-agnostic. Required on each call, a
 * module-cache hit: a copy kept for the worker would be the first file's components,
 * built with its React (freshRuntime, #719).
 */
function getRN(): Record<string, any> {
  try {
    return createRequire(path.join(workerRoot(), "package.json"))("react-native");
  } catch {
    return {};
  }
}

export function reanimated(): Preset {
  return builtInPreset({
    name: "reanimated",
    modules: {
      "react-native-reanimated": libraryMockModule(REANIMATED_MOCK, {
        exports: [
          "useSharedValue",
          "useAnimatedStyle",
          "useAnimatedProps",
          "useDerivedValue",
          "useAnimatedScrollHandler",
          "useComposedEventHandler",
          "useScrollOffset",
          "useScrollViewOffset",
          "useTimestamp",
          "useAnimatedGestureHandler",
          "useAnimatedReaction",
          "useAnimatedKeyboard",
          "useAnimatedSensor",
          "useReducedMotion",
          "useFrameCallback",
          "useEvent",
          "useHandler",
          "setGestureState",
          "withTiming",
          "withSpring",
          "withDecay",
          "withSequence",
          "withDelay",
          "withRepeat",
          "runOnJS",
          "runOnUI",
          "createAnimatedComponent",
          "addWhitelistedUIProps",
          "addWhitelistedNativeProps",
          "configureProps",
          // View/Text/Image/ScrollView/FlatList are properties of the default
          // export (`Animated.View`), never named exports of the real package.
          "Easing",
          "FadeIn",
          "FadeOut",
          "FadeInDown",
          "FadeInUp",
          "FadeInLeft",
          "FadeInRight",
          "FadeOutDown",
          "FadeOutUp",
          "FadeOutLeft",
          "FadeOutRight",
          "SlideInRight",
          "SlideInLeft",
          "SlideInUp",
          "SlideInDown",
          "SlideOutRight",
          "SlideOutLeft",
          "SlideOutUp",
          "SlideOutDown",
          "ZoomIn",
          "ZoomOut",
          "BounceIn",
          "BounceOut",
          "BounceInDown",
          "BounceInUp",
          "BounceInLeft",
          "BounceInRight",
          "FlipInEasyX",
          "FlipInEasyY",
          "FlipOutEasyX",
          "FlipOutEasyY",
          "LightSpeedInLeft",
          "LightSpeedInRight",
          "LightSpeedOutLeft",
          "LightSpeedOutRight",
          "PinwheelIn",
          "PinwheelOut",
          "StretchInX",
          "StretchInY",
          "StretchOutX",
          "StretchOutY",
          "RotateInDownLeft",
          "RotateInDownRight",
          "RotateInUpLeft",
          "RotateInUpRight",
          "RotateOutDownLeft",
          "RotateOutDownRight",
          "RotateOutUpLeft",
          "RotateOutUpRight",
          "Layout",
          "LinearTransition",
          "SequencedTransition",
          "FadingTransition",
          "JumpingTransition",
          "CurvedTransition",
          "EntryExitTransition",
          "interpolate",
          "interpolateColor",
          "clamp",
          "Extrapolation",
          "isSharedValue",
          "useAnimatedRef",
          "measure",
          "scrollTo",
          "cancelAnimation",
          "makeMutable",
          "SharedTransition",
          "SharedTransitionType",
          "ReduceMotion",
          "KeyboardState",
        ],
        factory: ({ React }) => {
          const { asHost } = hosts(React);
          // Reanimated 4's shared value shape (sharedValue above), as the corrections give.
          const createSharedValue = (init: any) => sharedValue(init);

          function useSharedValue(init: any) {
            return perComponent(React, () => sharedValue(initialValue(init)));
          }

          function useAnimatedStyle(updater: () => any) {
            return updater();
          }

          function useAnimatedProps(updater: () => any) {
            return updater();
          }

          const useDerivedValue = (updater: () => any) => derivedValue(React, updater);

          const { useAnimatedScrollHandler, useComposedEventHandler, useScrollOffset } =
            scrollHandlers(React, createSharedValue);
          // Reanimated's own, from the installed package (ownHelpers). Where its file
          // does not load, `interpolate` keeps the stand-in it always had (the first
          // output value), and `clamp` and `interpolateColor` say why they fail.
          const installedDir = reanimatedDir(workerRoot());
          const helpers = installedDir ? ownHelpers(installedDir) : {};
          const unavailable = (name: string) => unavailableHelper(name, installedDir);
          const interpolate = vi.fn(
            helpers.interpolate ??
              ((_value: number, _input: number[], output: number[]) => output[0]),
          );
          const interpolateColor = vi.fn(
            helpers.interpolateColor ?? unavailable("interpolateColor"),
          );
          const clamp = vi.fn(helpers.clamp ?? unavailable("clamp"));

          function useAnimatedGestureHandler(_handler: any) {
            return vi.fn();
          }

          function useAnimatedReaction(
            _prepare: () => any,
            _react: (prepared: any, previous: any) => void,
            _deps?: any[],
          ) {
            // No-op in tests — reaction doesn't fire
          }

          function useAnimatedKeyboard() {
            return {
              state: createSharedValue(0),
              height: createSharedValue(0),
            };
          }

          // A sensor that never moves: Reanimated's mock gives the same reading.
          function useAnimatedSensor(sensorType: number, config?: unknown) {
            const sensor = React.useRef(
              createSharedValue({ x: 0, y: 0, z: 0, interfaceOrientation: 0 }),
            ).current;
            return {
              sensor,
              unregister: () => {},
              isAvailable: false,
              config: config ?? {},
              sensorType,
            };
          }

          function useReducedMotion() {
            return false;
          }

          function useFrameCallback(_callback: (info: any) => void, _autostart?: boolean) {
            return {
              setActive: vi.fn(),
              isActive: false,
              callbackId: 0,
            };
          }

          // As reanimated's own mock answers them. Gesture Handler, which runs as itself
          // under the native engine, builds its Reanimated integration on these: an event
          // handler that never fires, a handler context, and gesture state set from a
          // worklet (it would assign its own fallback onto this module otherwise).
          function useEvent(_handler: unknown, _eventNames?: string[], _rebuild?: boolean) {
            return () => {};
          }
          function useHandler() {
            return { context: {}, doDependenciesDiffer: false, useWeb: false };
          }
          function setGestureState(_handlerTag: number, _newState: number) {}

          function withTiming(toValue: any, _config?: any, callback?: any) {
            callback?.({ finished: true, current: toValue });
            return toValue;
          }

          function withSpring(toValue: any, _config?: any, callback?: any) {
            callback?.({ finished: true, current: toValue });
            return toValue;
          }

          function withDecay(_config?: any, callback?: any) {
            callback?.({ finished: true, current: 0 });
            return 0;
          }

          function withSequence(...values: any[]) {
            return values[values.length - 1];
          }

          function withDelay(_delay: number, value: any) {
            return value;
          }

          function withRepeat(value: any) {
            return value;
          }

          function runOnJS(fn: Function) {
            return fn;
          }

          function runOnUI(fn: Function) {
            return fn;
          }

          // Init-time no-ops some libraries (and reanimated's own setup) call on
          // the default export, e.g. `Reanimated.addWhitelistedUIProps(...)`.
          function addWhitelistedUIProps(_props?: any) {}
          function addWhitelistedNativeProps(_props?: any) {}
          function configureProps() {}

          function createAnimatedComponent(component: any) {
            const Animated = React.forwardRef((props: any, ref: any) => {
              return React.createElement(asHost(component), { ...props, ref });
            });
            Animated.displayName = `Animated(${component.displayName || component.name || "Component"})`;
            return Animated;
          }

          // Built-in animated components (Animated.View, Animated.Text, …). Each
          // lazily wraps the *active* RN component at render time so it renders
          // through the real RN host under the native engine, or the mock under
          // the mock engine. Resolving lazily (not at factory time) avoids
          // touching RN before the engine's hooks are installed. Kept for this file's
          // mock once found, as this file's React Native.
          let activeRN: Record<string, any> | undefined;
          const rn = () => {
            if (activeRN) return activeRN;
            const found = getRN();
            if (Object.keys(found).length > 0) activeRN = found;
            return found;
          };
          function makeAnimatedHost(name: string) {
            const Comp = React.forwardRef((props: any, ref: any) => {
              const Base = rn()[name];
              if (!Base) {
                throw new VitestNativeError(
                  "PRESET_UNAVAILABLE",
                  `The reanimated preset needs React Native's '${name}' ` +
                    `component to build Animated.${name}, and react-native did not provide it.\n` +
                    `This usually means react-native resolved to something unexpected — a ` +
                    `partially installed copy, or a mock replacing the whole module. Check ` +
                    `that 'react-native' resolves in your project and that no vi.mock ` +
                    `replaces it wholesale.`,
                );
              }
              return React.createElement(asHost(Base), { ...props, ref });
            });
            Comp.displayName = `Animated.${name}`;
            return Comp;
          }

          const View = makeAnimatedHost("View");
          const Text = makeAnimatedHost("Text");
          const Image = makeAnimatedHost("Image");
          const ScrollView = withScrollEvents(React, makeAnimatedHost("ScrollView"));
          const FlatList = withScrollEvents(React, makeAnimatedHost("FlatList"));

          // Helper to create chainable layout animation presets. Each modifier is
          // `vi.fn(impl)`, not `.mockReturnValue()`: mockReset() (and `mockReset: true`)
          // keeps the first and drops the second, so a reset broke the chain.
          function createLayoutAnim() {
            const obj: any = {};
            obj.duration = vi.fn(() => obj);
            obj.delay = vi.fn(() => obj);
            obj.easing = vi.fn(() => obj);
            obj.damping = vi.fn(() => obj);
            obj.stiffness = vi.fn(() => obj);
            obj.mass = vi.fn(() => obj);
            obj.overshootClamping = vi.fn(() => obj);
            obj.restDisplacementThreshold = vi.fn(() => obj);
            obj.restSpeedThreshold = vi.fn(() => obj);
            obj.springify = vi.fn(() => obj);
            obj.withCallback = vi.fn(() => obj);
            obj.withInitialValues = vi.fn(() => obj);
            obj.randomDelay = vi.fn(() => obj);
            obj.build = vi.fn();
            return obj;
          }

          // `.mockReturnThis()` is dropped by mockReset() too; see createLayoutAnim.
          function returnThis(this: unknown) {
            return this;
          }

          return {
            default: {
              createAnimatedComponent,
              View,
              Text,
              Image,
              ScrollView,
              FlatList,
              addWhitelistedUIProps,
              addWhitelistedNativeProps,
              configureProps,
              // As on reanimated's own default export.
              interpolate,
              interpolateColor,
              clamp,
            },
            addWhitelistedUIProps,
            addWhitelistedNativeProps,
            configureProps,
            useSharedValue,
            useAnimatedStyle,
            useAnimatedProps,
            useDerivedValue,
            useAnimatedScrollHandler,
            useComposedEventHandler,
            useScrollOffset,
            useScrollViewOffset: useScrollOffset,
            // A shared value that stays 0: no frames advance in a test.
            useTimestamp: useScrollOffset,
            useAnimatedGestureHandler,
            useAnimatedReaction,
            useAnimatedKeyboard,
            useAnimatedSensor,
            useReducedMotion,
            useFrameCallback,
            useEvent,
            useHandler,
            setGestureState,
            withTiming,
            withSpring,
            withDecay,
            withSequence,
            withDelay,
            withRepeat,
            runOnJS,
            runOnUI,
            createAnimatedComponent,
            Easing: {
              linear: vi.fn((t: number) => t),
              ease: vi.fn((t: number) => t),
              quad: vi.fn((t: number) => t * t),
              cubic: vi.fn((t: number) => t * t * t),
              bezier: vi.fn(() => (t: number) => t),
              in: vi.fn((fn: Function) => fn),
              out: vi.fn((fn: Function) => fn),
              inOut: vi.fn((fn: Function) => fn),
            },
            // Entering animations
            FadeIn: createLayoutAnim(),
            FadeOut: createLayoutAnim(),
            FadeInDown: createLayoutAnim(),
            FadeInUp: createLayoutAnim(),
            FadeInLeft: createLayoutAnim(),
            FadeInRight: createLayoutAnim(),
            FadeOutDown: createLayoutAnim(),
            FadeOutUp: createLayoutAnim(),
            FadeOutLeft: createLayoutAnim(),
            FadeOutRight: createLayoutAnim(),
            SlideInRight: createLayoutAnim(),
            SlideInLeft: createLayoutAnim(),
            SlideInUp: createLayoutAnim(),
            SlideInDown: createLayoutAnim(),
            SlideOutRight: createLayoutAnim(),
            SlideOutLeft: createLayoutAnim(),
            SlideOutUp: createLayoutAnim(),
            SlideOutDown: createLayoutAnim(),
            ZoomIn: createLayoutAnim(),
            ZoomOut: createLayoutAnim(),
            BounceIn: createLayoutAnim(),
            BounceOut: createLayoutAnim(),
            BounceInDown: createLayoutAnim(),
            BounceInUp: createLayoutAnim(),
            BounceInLeft: createLayoutAnim(),
            BounceInRight: createLayoutAnim(),
            FlipInEasyX: createLayoutAnim(),
            FlipInEasyY: createLayoutAnim(),
            FlipOutEasyX: createLayoutAnim(),
            FlipOutEasyY: createLayoutAnim(),
            LightSpeedInLeft: createLayoutAnim(),
            LightSpeedInRight: createLayoutAnim(),
            LightSpeedOutLeft: createLayoutAnim(),
            LightSpeedOutRight: createLayoutAnim(),
            PinwheelIn: createLayoutAnim(),
            PinwheelOut: createLayoutAnim(),
            StretchInX: createLayoutAnim(),
            StretchInY: createLayoutAnim(),
            StretchOutX: createLayoutAnim(),
            StretchOutY: createLayoutAnim(),
            RotateInDownLeft: createLayoutAnim(),
            RotateInDownRight: createLayoutAnim(),
            RotateInUpLeft: createLayoutAnim(),
            RotateInUpRight: createLayoutAnim(),
            RotateOutDownLeft: createLayoutAnim(),
            RotateOutDownRight: createLayoutAnim(),
            RotateOutUpLeft: createLayoutAnim(),
            RotateOutUpRight: createLayoutAnim(),
            // Layout transitions
            Layout: createLayoutAnim(),
            LinearTransition: createLayoutAnim(),
            SequencedTransition: createLayoutAnim(),
            FadingTransition: createLayoutAnim(),
            JumpingTransition: createLayoutAnim(),
            CurvedTransition: createLayoutAnim(),
            EntryExitTransition: createLayoutAnim(),
            interpolate,
            interpolateColor,
            clamp,
            Extrapolation: { CLAMP: "clamp", EXTEND: "extend", IDENTITY: "identity" },
            // As reanimated's own: what its shared values (createSharedValue above) carry.
            isSharedValue: (value: any) => value?._isReanimatedSharedValue === true,
            useAnimatedRef: () => React.useRef(null),
            measure: vi.fn(() => ({ x: 0, y: 0, width: 0, height: 0, pageX: 0, pageY: 0 })),
            scrollTo: vi.fn(),
            cancelAnimation: vi.fn(),
            makeMutable: vi.fn((init: any) => createSharedValue(init)),
            SharedTransition: {
              duration: vi.fn(returnThis),
              custom: vi.fn(returnThis),
              progressAnimation: vi.fn(returnThis),
              defaultTransitionType: vi.fn(returnThis),
            },
            // From 4.8 (src/layoutReanimation/SharedTransition.ts).
            SharedTransitionType: {
              ANIMATION: "animation",
              PROGRESS_ANIMATION: "progressAnimation",
            },
            ReduceMotion: { System: "system", Always: "always", Never: "never" },
            KeyboardState: { UNKNOWN: 0, OPENING: 1, OPEN: 2, CLOSING: 3, CLOSED: 4 },
          };
        },
      }),
    },
  });
}
