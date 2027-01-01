// What React Native adds in 0.89, under the mock engine.
import React from "react";
import { act, render, screen } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as RN from "react-native";

const {
  AccessibilityInfo,
  AppState,
  DeviceEventEmitter,
  StatusBar,
  Text,
  useAppState,
  useVerticalBarEdgeIOS,
} = RN as any;

beforeEach(() => AppState._reset());

describe("useAppState", () => {
  const Status = () => <Text testID="state">{useAppState()}</Text>;
  const shown = () => screen.getByTestId("state").props.children;

  it("reads AppState and follows its changes", async () => {
    await render(<Status />);
    expect(shown()).toBe("active");
    await act(() => AppState._setState("background"));
    expect(shown()).toBe("background");
  });

  it("reports a state React Native does not name as unknown", async () => {
    AppState._setState("elsewhere");
    await render(<Status />);
    expect(shown()).toBe("unknown");
  });
});

describe("useVerticalBarEdgeIOS", () => {
  afterEach(() => vi.mocked(StatusBar.getVerticalBarEdgeIOS).mockReturnValue(null));
  const Edge = () => <Text testID="edge">{String(useVerticalBarEdgeIOS())}</Text>;

  it("reads StatusBar.getVerticalBarEdgeIOS, null by default", async () => {
    await render(<Edge />);
    expect(screen.getByTestId("edge").props.children).toBe("null");
  });

  it("follows a mocked edge", async () => {
    vi.mocked(StatusBar.getVerticalBarEdgeIOS).mockReturnValue("leading");
    await render(<Edge />);
    expect(screen.getByTestId("edge").props.children).toBe("leading");
  });

  it("renders again when the edge changes, and only then", async () => {
    await render(<Edge />);
    vi.mocked(StatusBar.getVerticalBarEdgeIOS).mockReturnValue("trailing");
    await screen.rerender(<Edge />);
    expect(screen.getByTestId("edge").props.children).toBe("null");
    await act(() => DeviceEventEmitter.emit("verticalBarEdgeDidChange", { edge: "trailing" }));
    expect(screen.getByTestId("edge").props.children).toBe("trailing");
  });
});

describe("AccessibilityInfo", () => {
  it.each([
    "isShowBordersEnabled",
    // Exported before 0.89, and missing from the mock until now.
    "isHighTextContrastEnabled",
    "isDarkerSystemColorsEnabled",
    "isAccessibilityServiceEnabled",
  ])("%s resolves to false", async (name) => {
    await expect(AccessibilityInfo[name]()).resolves.toBe(false);
  });
});
