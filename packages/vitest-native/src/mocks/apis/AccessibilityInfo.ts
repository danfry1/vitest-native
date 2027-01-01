import { vi } from "vitest";
import { mockFn } from "../mock-fn.js";
import { ownListeners, type DeviceEvents } from "./DeviceEventEmitter.js";

/** The device event behind each name `addEventListener` takes, from React Native's own map. */
const ANDROID_EVENTS: Record<string, string> = {
  change: "touchExplorationDidChange",
  reduceMotionChanged: "reduceMotionDidChange",
  highTextContrastChanged: "highTextContrastDidChange",
  screenReaderChanged: "touchExplorationDidChange",
  accessibilityServiceChanged: "accessibilityServiceDidChange",
  invertColorsChanged: "invertColorDidChange",
  grayscaleChanged: "grayscaleModeDidChange",
};
const IOS_EVENTS: Record<string, string> = {
  announcementFinished: "announcementFinished",
  boldTextChanged: "boldTextChanged",
  change: "screenReaderChanged",
  grayscaleChanged: "grayscaleChanged",
  invertColorsChanged: "invertColorsChanged",
  reduceMotionChanged: "reduceMotionChanged",
  reduceTransparencyChanged: "reduceTransparencyChanged",
  screenReaderChanged: "screenReaderChanged",
  darkerSystemColorsChanged: "darkerSystemColorsChanged",
  showBordersChanged: "showBordersChanged",
};

export function createAccessibilityInfoMock(events: DeviceEvents, getOS: () => string) {
  const listeners = ownListeners(events);
  return {
    isScreenReaderEnabled: vi.fn(async () => false),
    isBoldTextEnabled: vi.fn(async () => false),
    isGrayscaleEnabled: vi.fn(async () => false),
    isInvertColorsEnabled: vi.fn(async () => false),
    isReduceMotionEnabled: vi.fn(async () => false),
    isReduceTransparencyEnabled: vi.fn(async () => false),
    isHighTextContrastEnabled: vi.fn(async () => false),
    isDarkerSystemColorsEnabled: vi.fn(async () => false),
    isShowBordersEnabled: vi.fn(async () => false),
    isAccessibilityServiceEnabled: vi.fn(async () => {
      if (getOS() !== "android")
        throw new Error("isAccessibilityServiceEnabled is only available on Android");
      return false;
    }),
    prefersCrossFadeTransitions: vi.fn(async () => false),
    addEventListener: vi.fn((eventName: string, handler: Function) => {
      const event = (getOS() === "android" ? ANDROID_EVENTS : IOS_EVENTS)[eventName];
      return event ? listeners.add(event, handler) : { remove: mockFn() };
    }),
    announceForAccessibility: mockFn(),
    announceForAccessibilityWithOptions: mockFn(),
    setAccessibilityFocus: mockFn(),
    sendAccessibilityEvent: mockFn(),
    getRecommendedTimeoutMillis: vi.fn(async (originalTimeout: number) => originalTimeout),
    _reset: () => listeners.clear(),
  };
}
