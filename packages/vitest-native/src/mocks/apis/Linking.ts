import { vi } from "vitest";
import { invariant } from "../invariant.js";
import type { DeviceEvents } from "./DeviceEventEmitter.js";

function validateURL(url: unknown): void {
  invariant(typeof url === "string", `Invalid URL: should be a string. Was: ${url}`);
  invariant(url, "Invalid URL: cannot be empty");
}

export function createLinkingMock(events: DeviceEvents, getOS: () => string) {
  const listen = (event: string, handler: (...args: any[]) => unknown) => ({
    remove: vi.fn(events._listen(event, handler).remove),
  });
  return {
    openURL: vi.fn((url: string) => {
      validateURL(url);
      return Promise.resolve();
    }),
    canOpenURL: vi.fn((url: string) => {
      validateURL(url);
      return Promise.resolve(true);
    }),
    getInitialURL: vi.fn(() => Promise.resolve(null)),
    openSettings: vi.fn(() => Promise.resolve()),
    sendIntent: vi.fn(() =>
      getOS() === "android" ? Promise.resolve() : Promise.reject(new Error("Unsupported")),
    ),
    addEventListener: vi.fn(listen),
    // React Native's Linking is a NativeEventEmitter, so it has these too.
    addListener: vi.fn(listen),
    removeAllListeners: vi.fn((event: string) => {
      invariant(
        event != null,
        "`NativeEventEmitter.removeAllListener()` requires a non-null argument.",
      );
      events._removeAll(event);
    }),
    emit: vi.fn((event: string, ...args: any[]) => events._emit(event, ...args)),
    listenerCount: vi.fn((event: string) => events._count(event)),
  };
}
