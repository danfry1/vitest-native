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
  Platform,
  Share,
  Text,
  useWindowDimensions,
} from "react-native";
import { resetAllMocks, setPlatform } from "../src/helpers.js";
import { rememberPlatform } from "../src/mocks/apis/Platform.js";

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

  it("gives a back press handler the event, with the device's timestamp", () => {
    const handler = vi.fn(() => true);
    BackHandler.addEventListener("hardwareBackPress", handler);
    DeviceEventEmitter.emit("hardwareBackPress", { timeStamp: 42 });
    expect(handler).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ type: "hardwareBackPress", timeStamp: 42 }),
    );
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

  it("answers the deprecated requestPermission from request, with a warning", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.mocked(PermissionsAndroid.request).mockResolvedValueOnce("denied");
    const { CAMERA } = PermissionsAndroid.PERMISSIONS;
    await expect(PermissionsAndroid.requestPermission(CAMERA)).resolves.toBe(false);
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("is deprecated"));
    warn.mockRestore();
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

it("reads the physical pixels Android reports", () => {
  const pixels = { width: 1080, height: 1920, scale: 2, fontScale: 1 };
  DeviceEventEmitter.emit("didUpdateDimensions", {
    windowPhysicalPixels: pixels,
    screenPhysicalPixels: pixels,
  });
  expect(Dimensions.get("window")).toEqual({ ...pixels, width: 540, height: 960 });
});

describe("resetAllMocks", () => {
  it("keeps what a module listens for through its own NativeEventEmitter", () => {
    const heard = vi.fn();
    const subscription = new NativeEventEmitter().addListener("module-event", heard);
    resetAllMocks();
    DeviceEventEmitter.emit("module-event");
    expect(heard).toHaveBeenCalledOnce();
    subscription.remove();
  });

  it("drops listeners on the other emitters, and the APIs still hear the device", () => {
    const heard = vi.fn();
    DeviceEventEmitter.addListener("module-event", heard);
    NativeAppEventEmitter.addListener("module-event", heard);
    Keyboard.addListener("keyboardDidShow", heard);
    AppState.addEventListener("change", heard);
    resetAllMocks();

    DeviceEventEmitter.emit("module-event");
    DeviceEventEmitter.emit("keyboardDidShow", { endCoordinates: { height: 300 } });
    DeviceEventEmitter.emit("appStateDidChange", { app_state: "background" });
    expect(heard).not.toHaveBeenCalled();
    expect(Keyboard.isVisible()).toBe(true);
    expect(AppState.currentState).toBe("background");
  });

  it("returns to the platform the project runs on, not always iOS", () => {
    setPlatform("android");
    resetAllMocks();
    expect([Platform.OS, Platform.Version]).toEqual(["ios", "17.0"]);
    expect(Object.keys(Platform)).not.toContain("_reset");

    const supplied: Record<string, any> = { OS: "android", Version: 35 };
    rememberPlatform(supplied);
    Object.assign(supplied, { OS: "ios", Version: "17.0" });
    supplied._reset();
    expect(supplied).toEqual({ OS: "android", Version: 35 });
  });
});
