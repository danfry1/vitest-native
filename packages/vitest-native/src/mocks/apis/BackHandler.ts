import { vi } from "vitest";
import { mockFn } from "../mock-fn.js";
import type { DeviceEvents } from "./DeviceEventEmitter.js";

/** React Native hands each handler a DOM-style event, carrying the device's timestamp. */
function backPressEvent(nativeEvent?: { timeStamp?: number }): Event {
  const event = new Event("hardwareBackPress");
  if (nativeEvent?.timeStamp != null)
    Object.defineProperty(event, "timeStamp", { value: nativeEvent.timeStamp });
  return event;
}

export function createBackHandlerMock(events: DeviceEvents, getOS: () => string) {
  const handlers: Function[] = [];
  const remove = (handler: Function) => {
    const index = handlers.indexOf(handler);
    if (index !== -1) handlers.splice(index, 1);
  };

  const mock = {
    exitApp: mockFn(),
    addEventListener: vi.fn((_event: string, handler: Function) => {
      if (!handlers.includes(handler)) handlers.push(handler);
      return { remove: vi.fn(() => remove(handler)) };
    }),
    _simulateBackPress: (nativeEvent?: { timeStamp?: number }) => {
      const event = backPressEvent(nativeEvent);
      // The newest handler first; the first to return something truthy takes the press.
      for (let i = handlers.length - 1; i >= 0; i--) if (handlers[i]?.(event)) return;
      mock.exitApp();
    },
    _reset: () => {
      handlers.length = 0;
    },
  };
  // iOS has no back button, and React Native's BackHandler there hears nothing.
  events._observe("hardwareBackPress", (nativeEvent) => {
    if (getOS() === "android") mock._simulateBackPress(nativeEvent);
  });
  return mock;
}
