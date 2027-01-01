import React from "react";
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

/**
 * Sets the device's status bar and renders nothing. `hasAndroidColors` is React Native
 * before 0.87, which could set the bar's colors, translucency and activity indicator.
 */
export function createStatusBarMock(getOS: () => string = () => "ios", hasAndroidColors = false) {
  const entryOf = (props: any) => stackEntry(props, hasAndroidColors);

  class StatusBar extends React.Component<any> {
    static displayName = "StatusBar";
    static setBarStyle = mockFn();
    static setHidden = mockFn();
    static pushStackEntry = vi.fn((props: any) => entryOf(props));
    static popStackEntry = mockFn();
    static replaceStackEntry = vi.fn((_entry: any, props: any) => entryOf(props));
    // The edge of a vertical status bar (React Native 0.89), which most devices do not have.
    static getVerticalBarEdgeIOS = vi.fn((): "leading" | "trailing" | null => null);

    _stackEntry: unknown = null;

    componentDidMount() {
      this._stackEntry = StatusBar.pushStackEntry(this.props);
    }

    componentDidUpdate() {
      this._stackEntry = StatusBar.replaceStackEntry(this._stackEntry, this.props);
    }

    componentWillUnmount() {
      StatusBar.popStackEntry(this._stackEntry);
    }

    render() {
      return null;
    }
  }
  if (hasAndroidColors)
    Object.assign(StatusBar, {
      setBackgroundColor: mockFn(),
      setNetworkActivityIndicatorVisible: mockFn(),
      setTranslucent: mockFn(),
    });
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
