// How the mock components resolve `disabled`. The cross-check compares every combination
// with the real components. Switch copies `disabled` into accessibilityState on Android in
// every supported release and on iOS from 0.89, and the mock follows the installed release.
import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { describe, expect, it, vi } from "vitest";
import { buildReactNativeMock } from "../src/mocks/registry.js";

async function switchState(os: "ios" | "android", version: string | undefined, props: object) {
  const { Switch } = buildReactNativeMock(os, version) as any;
  await render(<Switch testID="s" {...props} />);
  return screen.getByTestId("s").props.accessibilityState;
}

describe("Switch disabled", () => {
  it.each([
    ["ios", "0.86.0", undefined],
    ["ios", "0.88.3", undefined],
    ["ios", "0.89.0-rc.1", { disabled: true }],
    ["ios", "0.90.0", { disabled: true }],
    ["ios", "1.0.0", { disabled: true }],
    ["ios", undefined, { disabled: true }],
    ["android", "0.86.0", { disabled: true }],
  ] as const)("on %s with React Native %s", async (os, version, state) => {
    expect(await switchState(os, version, { disabled: true })).toEqual(state);
  });

  it("gives Android's host enabled in place of disabled, as React Native does", async () => {
    const { Switch } = buildReactNativeMock("android") as any;
    await render(<Switch testID="s" disabled />);
    expect(screen.getByTestId("s").props).toMatchObject({ enabled: false });
    expect(screen.getByTestId("s").props).not.toHaveProperty("disabled");
  });

  it("keeps the rest of accessibilityState, and lets disabled={false} win", async () => {
    const accessibilityState = { busy: true, disabled: true };
    expect(await switchState("ios", "0.89.1", { disabled: false, accessibilityState })).toEqual({
      busy: true,
      disabled: false,
    });
  });
});

describe("a touchable disabled through accessibilityState", () => {
  const { Pressable, Text, TouchableOpacity } = buildReactNativeMock() as any;

  it("ignores its own press and passes a nested one", async () => {
    const outer = vi.fn();
    const inner = vi.fn();
    await render(
      <TouchableOpacity
        testID="outer"
        onPress={outer}
        onLongPress={outer}
        accessibilityState={{ disabled: true }}
      >
        <Pressable testID="inner" onPress={inner} />
      </TouchableOpacity>,
    );
    await fireEvent.press(screen.getByTestId("outer"));
    await fireEvent(screen.getByTestId("outer"), "longPress");
    await fireEvent.press(screen.getByTestId("inner"));
    expect(outer).not.toHaveBeenCalled();
    expect(inner).toHaveBeenCalledOnce();
  });

  it.each([TouchableOpacity, Pressable])(
    "stays disabled with the caller's own responder props (%#)",
    async (Component) => {
      const onPress = vi.fn();
      await render(
        <Component testID="c" onPress={onPress} disabled onStartShouldSetResponder={() => true} />,
      );
      await fireEvent.press(screen.getByTestId("c"));
      expect(onPress).not.toHaveBeenCalled();
    },
  );

  it.each([TouchableOpacity, Pressable, Text])(
    "is enabled by disabled={false} (%#)",
    async (Component) => {
      const onPress = vi.fn();
      await render(
        <Component
          testID="c"
          onPress={onPress}
          disabled={false}
          aria-disabled
          accessibilityState={{ disabled: true }}
        />,
      );
      expect(screen.getByTestId("c")).toBeEnabled();
      await fireEvent.press(screen.getByTestId("c"));
      expect(onPress).toHaveBeenCalledOnce();
    },
  );
});
