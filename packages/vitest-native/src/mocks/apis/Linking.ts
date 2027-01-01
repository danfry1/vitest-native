import { vi } from "vitest";
import { ownListeners, type DeviceEvents } from "./DeviceEventEmitter.js";

function validateURL(url: unknown): void {
  if (typeof url !== "string") throw new Error(`Invalid URL: should be a string. Was: ${url}`);
  if (!url) throw new Error("Invalid URL: cannot be empty");
}

export function createLinkingMock(events: DeviceEvents, getOS: () => string) {
  const listeners = ownListeners(events);
  const listen = (event: string, handler: Function) => listeners.add(event, handler);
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
    removeAllListeners: vi.fn((event?: string) => listeners.clear(event)),
    emit: vi.fn((event: string, ...args: any[]) => events._emit(event, ...args)),
    listenerCount: vi.fn((event: string) => events._count(event)),
    _reset: () => listeners.clear(),
  };
}
