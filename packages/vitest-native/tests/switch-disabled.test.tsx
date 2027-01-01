// React Native's Switch copies `disabled` into accessibilityState on Android in every
// supported release, and on iOS from 0.89. The mock follows the installed release; the
// cross-check compares it with the real component on each.
import React from "react";
import { render, screen } from "@testing-library/react-native";
import { describe, expect, it } from "vitest";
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

  it("keeps the rest of accessibilityState, and lets disabled={false} win", async () => {
    const accessibilityState = { busy: true, disabled: true };
    expect(await switchState("ios", "0.89.1", { disabled: false, accessibilityState })).toEqual({
      busy: true,
      disabled: false,
    });
  });
});
