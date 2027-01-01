// The hooks React Native exports from 0.89, run as React Native's own code: they read
// native modules the engine provides. Older releases do not export them.
import React from "react";
import { act, render, screen } from "@testing-library/react-native";
import { describe, expect, it, vi } from "vitest";
import * as RN from "react-native";

const { DeviceEventEmitter, StatusBar, Text, useAppState, useVerticalBarEdgeIOS } = RN as any;

describe.skipIf(useAppState === undefined)("React Native 0.89's hooks", () => {
  it("useAppState follows the app state React Native is sent", async () => {
    const Status = () => <Text testID="state">{useAppState()}</Text>;
    await render(<Status />);
    await act(() => DeviceEventEmitter.emit("appStateDidChange", { app_state: "background" }));
    expect(screen.getByTestId("state").props.children).toBe("background");
    await act(() => DeviceEventEmitter.emit("appStateDidChange", { app_state: "active" }));
    expect(screen.getByTestId("state").props.children).toBe("active");
  });

  it("useVerticalBarEdgeIOS reports no vertical bar", async () => {
    const Edge = () => <Text testID="edge">{String(useVerticalBarEdgeIOS())}</Text>;
    await render(<Edge />);
    expect(screen.getByTestId("edge").props.children).toBe("null");
  });

  it("useVerticalBarEdgeIOS renders again when the edge changes, and only then", async () => {
    const Edge = () => <Text testID="edge">{String(useVerticalBarEdgeIOS())}</Text>;
    await render(<Edge />);
    const edge = vi.spyOn(StatusBar, "getVerticalBarEdgeIOS").mockReturnValue("trailing");
    await screen.rerender(<Edge />);
    expect(screen.getByTestId("edge").props.children).toBe("null");
    await act(() => DeviceEventEmitter.emit("verticalBarEdgeDidChange", { edge: "trailing" }));
    expect(screen.getByTestId("edge").props.children).toBe("trailing");
    edge.mockRestore();
  });
});
