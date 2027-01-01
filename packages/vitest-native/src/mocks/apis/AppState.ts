import { vi } from "vitest";
import { ownListeners, type DeviceEvents } from "./DeviceEventEmitter.js";

/**
 * Resting app state, written once — see Keyboard.ts for why not twice.
 *
 * "active" (a foregrounded app) is the mock's choice, not something real React
 * Native reports under Node: there it reads from a native module that only exists on
 * a device, so it is undefined, as it also is under Jest with React Native's own
 * preset. Recorded in crosscheck/known-differences.json.
 */
const RESTING_STATE = "active";

export function createAppStateMock(events: DeviceEvents) {
  const listeners = ownListeners(events);

  const mock: any = {
    currentState: RESTING_STATE as string,
    isAvailable: true,
    addEventListener: vi.fn((type: string, handler: Function) => {
      switch (type) {
        case "change":
          return listeners.add("appStateDidChange", handler, (data) => handler(data?.app_state));
        case "memoryWarning":
          return listeners.add("memoryWarning", handler);
        case "blur":
        case "focus":
          return listeners.add("appStateFocusChange", handler, (hasFocus) => {
            if (Boolean(hasFocus) === (type === "focus")) handler();
          });
      }
      throw new Error(`Trying to subscribe to unknown event: ${type}`);
    }),
    _setState: (state: string) => events._emit("appStateDidChange", { app_state: state }),
    _reset: () => {
      mock.currentState = RESTING_STATE;
      listeners.clear();
    },
  };
  events._observe("appStateDidChange", (data) => {
    mock.currentState = data?.app_state;
  });

  return mock;
}
