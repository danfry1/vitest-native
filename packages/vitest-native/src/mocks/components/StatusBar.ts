import React from "react";
import { vi } from "vitest";
import { mockFn } from "../mock-fn.js";

export function createStatusBarMock() {
  function StatusBar(props: any) {
    return React.createElement("StatusBar", props);
  }
  StatusBar.displayName = "StatusBar";
  StatusBar.setBarStyle = mockFn();
  StatusBar.setBackgroundColor = mockFn();
  StatusBar.setHidden = mockFn();
  StatusBar.setNetworkActivityIndicatorVisible = mockFn();
  StatusBar.setTranslucent = mockFn();
  StatusBar.pushStackEntry = vi.fn(() => ({}));
  StatusBar.popStackEntry = mockFn();
  StatusBar.replaceStackEntry = vi.fn(() => ({}));
  // The edge of a vertical status bar (React Native 0.89), which most devices do not have.
  StatusBar.getVerticalBarEdgeIOS = vi.fn((): "leading" | "trailing" | null => null);
  StatusBar.currentHeight = 44;
  return StatusBar;
}
