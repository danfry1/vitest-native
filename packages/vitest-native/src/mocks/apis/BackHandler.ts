import { vi } from "vitest";
import { mockFn } from "../mock-fn.js";
import type { DeviceEvents } from "./DeviceEventEmitter.js";

export function createBackHandlerMock(events: DeviceEvents, getOS: () => string) {
  const listeners = new Set<Function>();

  const mock = {
    exitApp: mockFn(),
    addEventListener: vi.fn((event: string, handler: Function) => {
      if (event === "hardwareBackPress") {
        listeners.add(handler);
      }
      return { remove: vi.fn(() => listeners.delete(handler)) };
    }),
    _simulateBackPress: () => {
      // Iterate in reverse (last registered first, matching real RN behavior)
      const handlers = [...listeners].reverse();
      for (const handler of handlers) {
        if (handler()) return; // handler consumed the event
      }
      mock.exitApp();
    },
    _reset: () => {
      listeners.clear();
    },
  };
  // iOS has no back button, and React Native's BackHandler there hears nothing.
  events._observe("hardwareBackPress", () => {
    if (getOS() === "android") mock._simulateBackPress();
  });
  return mock;
}
