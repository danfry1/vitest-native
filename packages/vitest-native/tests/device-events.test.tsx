// Device events and refused calls the cross-check cannot compare: Android's paths, which
// React Native keeps in files it does not load here, and what a reset clears.
import React from "react";
import { act, render, screen } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AccessibilityInfo,
  AppState,
  BackHandler,
  DeviceEventEmitter,
  Dimensions,
  Keyboard,
  Linking,
  NativeAppEventEmitter,
  NativeEventEmitter,
  PermissionsAndroid,
  Share,
  Text,
  useWindowDimensions,
} from "react-native";
import { resetAllMocks, setPlatform } from "../src/helpers.js";

beforeEach(() => resetAllMocks());
afterEach(() => resetAllMocks());

describe("on Android", () => {
  beforeEach(() => setPlatform("android"));

  it("sends a back press to the newest handler first, and exits when none takes it", () => {
    const exitApp = vi.mocked(BackHandler.exitApp);
    exitApp.mockClear();
    const calls: string[] = [];
    BackHandler.addEventListener("hardwareBackPress", () => {
      calls.push("older");
      return false;
    });
    const newer = BackHandler.addEventListener("hardwareBackPress", () => {
      calls.push("newer");
      return true;
    });
    DeviceEventEmitter.emit("hardwareBackPress");
    expect(calls).toEqual(["newer"]);
    expect(exitApp).not.toHaveBeenCalled();

    newer.remove();
    DeviceEventEmitter.emit("hardwareBackPress");
    expect(calls).toEqual(["newer", "older"]);
    expect(exitApp).toHaveBeenCalledOnce();
  });

  it("names accessibility events as Android's native module does", () => {
    const changed = vi.fn();
    AccessibilityInfo.addEventListener("screenReaderChanged", changed);
    DeviceEventEmitter.emit("screenReaderChanged", false);
    DeviceEventEmitter.emit("touchExplorationDidChange", true);
    expect(changed.mock.calls).toEqual([[true]]);
  });

  it("answers what only Android has", async () => {
    await expect(AccessibilityInfo.isAccessibilityServiceEnabled()).resolves.toBe(false);
    await expect(Linking.sendIntent("action")).resolves.toBeUndefined();
  });

  it("grants permissions until a test says otherwise", async () => {
    const { CAMERA } = PermissionsAndroid.PERMISSIONS;
    await expect(PermissionsAndroid.request(CAMERA)).resolves.toBe("granted");
    vi.mocked(PermissionsAndroid.request).mockResolvedValueOnce("never_ask_again");
    await expect(PermissionsAndroid.request(CAMERA)).resolves.toBe("never_ask_again");
  });

  it("refuses to share a title that is not a string", () => {
    const content = { message: "m", title: 5 as unknown as string };
    expect(() => Share.share(content)).toThrow("Invalid title: title should be a string.");
  });
});

it("lays a screen out again when the device reports new dimensions", async () => {
  const Width = () => <Text testID="width">{useWindowDimensions().width}</Text>;
  await render(<Width />);
  const window = { ...Dimensions.get("window"), width: 1024 };
  await act(() => DeviceEventEmitter.emit("didUpdateDimensions", { window, screen: window }));
  expect(screen.getByTestId("width").props.children).toBe(1024);
});

it("resetAllMocks drops every listener, and the APIs still hear the device afterwards", () => {
  const heard = vi.fn();
  DeviceEventEmitter.addListener("module-event", heard);
  NativeAppEventEmitter.addListener("module-event", heard);
  new NativeEventEmitter().addListener("module-event", heard);
  Keyboard.addListener("keyboardDidShow", heard);
  AppState.addEventListener("change", heard);
  Linking.addEventListener("url", heard);
  resetAllMocks();

  DeviceEventEmitter.emit("module-event");
  DeviceEventEmitter.emit("url", { url: "app://x" });
  DeviceEventEmitter.emit("keyboardDidShow", { endCoordinates: { height: 300 } });
  DeviceEventEmitter.emit("appStateDidChange", { app_state: "background" });
  expect(heard).not.toHaveBeenCalled();
  expect(Keyboard.isVisible()).toBe(true);
  expect(AppState.currentState).toBe("background");
});
