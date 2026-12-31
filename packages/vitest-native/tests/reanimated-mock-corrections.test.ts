/**
 * Which names of reanimated's own mock the native engine replaces (mockCorrections):
 * each only while the mock still answers it with a no-op, so a reanimated whose mock
 * does better keeps its own. The no-op mock here is shaped as 4.7.1's (src/mock.ts);
 * the native suite runs the installed one (tests-native/reanimated.test.tsx).
 */
import React from "react";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { derivedValue, mockCorrections, sharedValue } from "../src/presets/reanimated.js";
import { renderHook } from "@testing-library/react-native";

const dir = path.dirname(
  createRequire(import.meta.url).resolve("react-native-reanimated/package.json"),
);
const NOOP = () => {};

/** The names in question, as reanimated 4.7.1's mock has them. */
function noOpMock() {
  return {
    interpolate: NOOP,
    clamp: NOOP,
    interpolateColor: NOOP,
    useAnimatedScrollHandler: () => NOOP,
    useComposedEventHandler: () => NOOP,
    useScrollOffset: () => ({ value: 0 }),
    useScrollViewOffset: () => ({ value: 0 }),
    useTimestamp: () => ({ value: 0 }),
    useDerivedValue: (updater: () => number) => ({ value: updater(), get: () => updater() }),
    useAnimatedKeyboard: () => ({ height: 0, state: 0 }),
    useAnimatedSensor: () => ({ sensor: { value: { x: 0, y: 0, z: 0 } } }),
    makeMutable: (value: number) => value,
    useSharedValue: (value: number) => ({ value, get: () => value }),
    default: { interpolate: NOOP, clamp: NOOP, ScrollView: () => null },
  };
}

/** The same names, as a mock that does what they say. */
function workingMock() {
  // Reanimated 4's shared value, its listeners included.
  const value = sharedValue(0);
  return {
    interpolate: () => "theirs",
    clamp: () => "theirs",
    interpolateColor: () => "theirs",
    // Dispatching on the event's name, as reanimated's own scroll handler does.
    useAnimatedScrollHandler:
      (handlers: { onScroll: (e: unknown) => void }) =>
      (e: { nativeEvent: { eventName?: string } }) => {
        if (e.nativeEvent.eventName?.endsWith("onScroll")) handlers.onScroll(e.nativeEvent);
      },
    useComposedEventHandler: (hs: ((e: unknown) => void)[]) => (e: unknown) =>
      hs.forEach((h) => h(e)),
    useScrollOffset: () => value,
    useScrollViewOffset: () => value,
    useTimestamp: () => value,
    useDerivedValue: () => value,
    useAnimatedKeyboard: () => ({ height: value, state: value }),
    useAnimatedSensor: () => ({ sensor: value }),
    makeMutable: () => value,
    useSharedValue: () => value,
    default: { interpolate: () => "theirs", clamp: () => "theirs", ScrollView: () => null },
  };
}

/**
 * The same names, as reanimated 4.8's mock has them: values with the whole shape whose
 * listeners are never called, kept by hooks that use React's useState.
 */
function deafMock() {
  const deaf = (value: unknown) => ({
    _isReanimatedSharedValue: true,
    value,
    get: () => value,
    set: NOOP,
    modify: NOOP,
    addListener: NOOP,
    removeListener: NOOP,
  });
  const held = (init: unknown) => React.useState(() => deaf(init))[0];
  return {
    ...noOpMock(),
    makeMutable: deaf,
    useDerivedValue: (updater: () => unknown) => deaf(updater()),
    useSharedValue: held,
    useScrollOffset: () => held(0),
    useScrollViewOffset: () => held(0),
    useTimestamp: () => held(0),
  };
}

/** Every name that gives shared values. */
const VALUE_NAMES = [
  "useSharedValue",
  "makeMutable",
  "useDerivedValue",
  "useScrollOffset",
  "useScrollViewOffset",
  "useTimestamp",
  "useAnimatedKeyboard",
  "useAnimatedSensor",
] as const;

const NAMES = [
  "useSharedValue",
  "interpolate",
  "clamp",
  "useAnimatedScrollHandler",
  "useComposedEventHandler",
  "useScrollOffset",
  "useScrollViewOffset",
  "useTimestamp",
  "useDerivedValue",
  "useAnimatedKeyboard",
  "useAnimatedSensor",
  "makeMutable",
] as const;

describe("reanimated mock corrections", () => {
  it("replace each name the mock answers with a no-op", () => {
    const mock = noOpMock();
    const fixed = mockCorrections(React, mock, dir);
    for (const name of NAMES) expect(fixed[name], name).not.toBe(mock[name]);
    expect(fixed.interpolate(5, [0, 10], [0, 100])).toBe(50);
    expect(fixed.clamp(5, 0, 3)).toBe(3);
    expect(fixed.default.interpolate(5, [0, 10], [0, 100])).toBe(50);
    expect(fixed.default.ScrollView).not.toBe(mock.default.ScrollView);
    // Its shared values gain listeners, on the mock's own value.
    expect(fixed.useSharedValue).not.toBe(mock.useSharedValue);
    const shared = fixed.useSharedValue(1);
    const seen: unknown[] = [];
    expect("addListener" in shared && "removeListener" in shared).toBe(true);
    shared.addListener(7, (value: unknown) => seen.push(value));
    shared.value = 2;
    shared.removeListener(7);
    shared.value = 3;
    expect(seen).toEqual([2]);
    expect(shared.get()).toBe(3); // a whole shared value: get() reads what was written
  });

  // Every helper given, so each probe runs whatever this worker's reanimated loads: a
  // missing helper keeps the name unprobed.
  const allHelpers = {
    interpolate: () => 50,
    clamp: () => 3,
    interpolateColor: () => "rgba(0, 0, 0, 1)",
  };

  it("keep each name the mock answers itself", () => {
    const mock = workingMock();
    const fixed = mockCorrections(React, mock, dir, false, allHelpers);
    for (const name of [...NAMES, "interpolateColor"] as const) {
      expect(fixed[name], name).toBe(mock[name]);
    }
    expect(fixed.default.interpolate).toBe(mock.default.interpolate);
    expect(fixed.default.ScrollView).toBe(mock.default.ScrollView);
  });

  it("replace a no-op interpolateColor with reanimated's own", () => {
    const fixed = mockCorrections(React, noOpMock(), dir, false, allHelpers);
    expect(fixed.interpolateColor).toBe(allHelpers.interpolateColor);
  });

  it("keep a hook that needs a render (it throws outside one)", () => {
    const needsRender = () => {
      throw new Error("Invalid hook call");
    };
    const mock = {
      ...noOpMock(),
      ...workingMock(),
      useAnimatedScrollHandler: needsRender,
      useComposedEventHandler: needsRender,
      useScrollOffset: needsRender,
    };
    const fixed = mockCorrections(React, mock, dir);
    expect(fixed.useAnimatedScrollHandler).toBe(needsRender);
    expect(fixed.useComposedEventHandler).toBe(needsRender);
    expect(fixed.useScrollOffset).toBe(needsRender);
  });

  it("replace every shared value when the mock's never call their listeners", async () => {
    const mock = deafMock();
    const fixed = mockCorrections(React, mock, dir);
    for (const name of VALUE_NAMES) expect(fixed[name], name).not.toBe(mock[name]);
    const { result } = await renderHook(() => {
      const progress = fixed.useSharedValue(0);
      return { progress, sweep: fixed.useDerivedValue(() => progress.get() * 360) };
    });
    result.current.progress.set(0.5);
    expect(result.current.sweep.get()).toBe(180);
  });

  // A derived value follows only values that record their reads.
  it.each(VALUE_NAMES)("replace every shared value when only %s gives a broken one", (name) => {
    const mock = { ...workingMock(), [name]: noOpMock()[name] } as Record<string, any>;
    const fixed = mockCorrections(React, mock, dir, false, allHelpers);
    for (const other of VALUE_NAMES) expect(fixed[other], other).not.toBe(mock[other]);
  });

  // `require("react-native-reanimated")` for the first time in a component's body.
  it("add no hook to a component that is rendering while they are made", async () => {
    let fixed: Record<string, any> | undefined;
    const { result, rerender } = await renderHook(() => {
      fixed ??= mockCorrections(React, deafMock(), dir);
      return fixed.useSharedValue(1);
    });
    const first = result.current;
    await rerender(undefined);
    expect(result.current).toBe(first);
  });

  it("call the mock's keyboard and sensor hooks on every render", async () => {
    const calls = { keyboard: 0, sensor: 0 };
    const mock = {
      ...deafMock(),
      useAnimatedKeyboard: () => {
        calls.keyboard++;
        return React.useState(() => ({ height: 0, state: 0 }))[0];
      },
      useAnimatedSensor: () => {
        calls.sensor++;
        return React.useState(() => ({ sensor: { value: { x: 7 } } }))[0];
      },
    };
    const fixed = mockCorrections(React, mock, dir);
    calls.keyboard = calls.sensor = 0;
    const { result, rerender } = await renderHook(() => ({
      keyboard: fixed.useAnimatedKeyboard(),
      sensor: fixed.useAnimatedSensor(1),
    }));
    const first = result.current;
    await rerender(undefined);
    expect(calls).toEqual({ keyboard: 2, sensor: 2 });
    expect(result.current.keyboard).toBe(first.keyboard);
    expect(result.current.sensor.sensor.get()).toEqual({ x: 7 });
  });

  it("call an initial value given as a function, and use a provided scroll offset", () => {
    const fixed = mockCorrections(React, noOpMock(), dir);
    expect(fixed.useSharedValue(() => 5).value).toBe(5);
    const offset = fixed.makeMutable(3);
    expect(fixed.useScrollOffset(null, offset)).toBe(offset);
    expect(fixed.useScrollViewOffset(null, offset)).toBe(offset);
  });

  it("probe hooks without printing what a hook that needs a render logs", () => {
    const needsRender = () => {
      console.error("Invalid hook call");
      throw new Error("Invalid hook call");
    };
    const error = console.error;
    const spy = vi.fn();
    console.error = spy;
    try {
      mockCorrections(
        React,
        {
          ...noOpMock(),
          useAnimatedScrollHandler: needsRender,
          useComposedEventHandler: needsRender,
          useScrollOffset: needsRender,
          useSharedValue: needsRender,
        },
        dir,
      );
      expect(spy).not.toHaveBeenCalled();
      expect(console.error).toBe(spy);
    } finally {
      console.error = error;
    }
  });
});

/** React 19's hook dispatcher slot, which useRefOrNull (src/presets/reanimated.ts) reads. */
const INTERNALS = "__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE";
const dispatcherOf = (react: typeof React) => (react as Record<string, any>)[INTERNALS].H;

/** The corrected useSharedValue, built with `react`. */
const fixedSharedValue = (react: typeof React) =>
  mockCorrections(react, noOpMock(), dir).useSharedValue;

/** A React whose dispatcher slot holds `H`, with `useRef` replaced. */
const reactWith = (H: unknown, useRef: () => unknown) =>
  ({ ...React, useRef, [INTERNALS]: { H } }) as unknown as typeof React;

// useRefOrNull tells a render from no render by React's private dispatcher. A React
// upgrade that changes what it reads fails here by name.
describe("the installed React's dispatcher, as the reanimated preset reads it", () => {
  it("is in the client internals' H field", () => {
    const internals = (React as Record<string, any>)[INTERNALS];
    expect(internals, `React ${React.version}`).toHaveProperty("H");
  });

  it("is the context-only one between renders (useRef is useState), not inside one", async () => {
    let inside: Record<string, unknown> | undefined;
    await renderHook(() => {
      inside = dispatcherOf(React);
    });
    expect(inside?.useRef, "inside a render").not.toBe(inside?.useState);
    const between = dispatcherOf(React);
    expect(between, "after a render").not.toBeNull();
    expect(between.useRef, "after a render").toBe(between.useState);
  });
});

// Reanimated's mock gives shared values anywhere, as it calls no React hook; the corrected
// hooks answer where React cannot run one, and catch nothing from React (#747).
describe("reanimated's corrected hooks outside a render", () => {
  it("answer before any render (React's dispatcher is null)", () => {
    const useRef = vi.fn();
    expect(fixedSharedValue(reactWith(null, useRef))(4).value).toBe(4);
    expect(useRef).not.toHaveBeenCalled();
  });

  it("answer after a render (React's context-only dispatcher)", async () => {
    await renderHook(() => null);
    expect(fixedSharedValue(React)(7).value).toBe(7);
  });

  it("keep one shared value per component inside a render", async () => {
    const useSharedValue = fixedSharedValue(React);
    const { result, rerender } = await renderHook(() => useSharedValue(1));
    const first = result.current;
    await rerender(undefined);
    expect(result.current).toBe(first);
  });

  // Inside a render, an error useRef throws is React's to report, its invalid-hook-call
  // error included (a second copy of React raises it there).
  it.each([
    new Error(
      "Invalid hook call. Hooks can only be called inside of the body of a function component.",
    ),
    new TypeError("not React's: a bug elsewhere"),
  ])("let an error from useRef inside a render propagate: %s", (error) => {
    const rendering = { useRef: () => {}, useState: () => {} };
    const useSharedValue = fixedSharedValue(
      reactWith(rendering, () => {
        throw error;
      }),
    );
    expect(() => useSharedValue(6)).toThrow(error);
  });

  // React's internals are private: a React without them must not read as "outside a
  // render". It calls useRef, so inside a render the ref is React's own.
  it("call useRef for a React without the client internals", () => {
    const ref = { current: null as unknown };
    const useRef = vi.fn(() => ref);
    const { [INTERNALS]: _drop, ...rest } = React as Record<string, any>;
    const useSharedValue = fixedSharedValue({ ...rest, useRef } as unknown as typeof React);
    const first = useSharedValue(8);
    expect(useRef).toHaveBeenCalled();
    expect(useSharedValue(9), "one shared value per component, held in the ref").toBe(first);
  });
});

// Reanimated keeps a derived value current with a mapper over the shared values its
// updater reads, run on every change of one (at once under Jest). Its mock computes the
// updater at render only, so a read after set() was stale (#351). Outside a render here,
// as the mock's hooks allow; tests-native/reanimated-shapes/derived-values.test.tsx renders.
describe("derived values", () => {
  it("the corrected useDerivedValue follows the shared values its updater reads", () => {
    const fixed = mockCorrections(React, noOpMock(), dir);
    const progress = fixed.useSharedValue(0);
    const sweep = fixed.useDerivedValue(() => progress.get() * 360);
    expect(sweep.get()).toBe(0);
    progress.set(0.5);
    expect(sweep.get()).toBe(180);
    progress.value = 1;
    expect(sweep.value).toBe(360);
  });

  it("a chain follows, listeners hear a changed result once, and reads are re-taken each run", () => {
    const flag = sharedValue(true);
    const a = sharedValue(1);
    const b = sharedValue(10);
    const picked = derivedValue(React, () => (flag.get() ? a.get() : b.get()));
    const doubled = derivedValue(React, () => picked.value * 2);
    const heard = vi.fn();
    doubled.addListener(1, heard);
    a.set(2);
    expect(doubled.get()).toBe(4);
    expect(heard).toHaveBeenCalledTimes(1);
    flag.set(false);
    expect(doubled.get()).toBe(20);
    a.set(3); // no longer read
    expect(heard).toHaveBeenCalledTimes(2);
    b.set(11);
    expect(doubled.get()).toBe(22);
  });
});
