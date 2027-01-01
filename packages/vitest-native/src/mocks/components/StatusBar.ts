import { vi } from "vitest";
import { mockFn } from "../mock-fn.js";

/** The height the mock gives Android's status bar. */
export const STATUS_BAR_HEIGHT = 44;

/** What React Native keeps for a mounted status bar, and hands back to pop or replace. */
function stackEntry(props: any, hasAndroidColors: boolean) {
  const { animated = false, barStyle, hidden, backgroundColor } = props ?? {};
  const transition = props?.showHideTransition ?? "fade";
  const entry = {
    barStyle: barStyle != null ? { value: barStyle, animated } : null,
    hidden: hidden != null ? { value: hidden, animated, transition } : null,
  };
  if (!hasAndroidColors) return entry;
  return {
    ...entry,
    backgroundColor: backgroundColor != null ? { value: backgroundColor, animated } : null,
    translucent: props?.translucent,
    networkActivityIndicatorVisible: props?.networkActivityIndicatorVisible,
  };
}

/** `hasAndroidColors`: React Native before 0.88, whose entries carry the props it removed. */
export function createStatusBarMock(getOS: () => string = () => "ios", hasAndroidColors = false) {
  /** Sets the device's status bar, and renders nothing. */
  function StatusBar(_props: any) {
    return null;
  }
  StatusBar.displayName = "StatusBar";
  StatusBar.setBarStyle = mockFn();
  StatusBar.setBackgroundColor = mockFn();
  StatusBar.setHidden = mockFn();
  StatusBar.setNetworkActivityIndicatorVisible = mockFn();
  StatusBar.setTranslucent = mockFn();
  StatusBar.pushStackEntry = vi.fn((props: any) => stackEntry(props, hasAndroidColors));
  StatusBar.popStackEntry = mockFn();
  StatusBar.replaceStackEntry = vi.fn((_entry: any, props: any) =>
    stackEntry(props, hasAndroidColors),
  );
  // The edge of a vertical status bar (React Native 0.89), which most devices do not have.
  StatusBar.getVerticalBarEdgeIOS = vi.fn((): "leading" | "trailing" | null => null);
  // Android only. It follows setPlatform() until a test sets a height of its own.
  Object.defineProperty(StatusBar, "currentHeight", {
    configurable: true,
    enumerable: true,
    get: () => (getOS() === "android" ? STATUS_BAR_HEIGHT : null),
    set(value) {
      Object.defineProperty(StatusBar, "currentHeight", { value, writable: true });
    },
  });
  return StatusBar as typeof StatusBar & { currentHeight: number | null };
}
