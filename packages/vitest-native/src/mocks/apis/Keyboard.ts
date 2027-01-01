import { vi } from "vitest";
import { mockFn } from "../mock-fn.js";
import { invariant } from "../invariant.js";
import { ownListeners, type DeviceEvents } from "./DeviceEventEmitter.js";

/**
 * The keyboard's resting state, written once.
 *
 * It used to be repeated at construction and in dismiss/_hide/_reset, which is the
 * shape that lets a wrong initial value pass every gate: suites call `_reset()`
 * before asserting, so they observe the reset path and never the value the mock is
 * actually built with. Changing the construction-time values alone was caught by
 * neither the mock suite nor the cross-check. One constant, so the two cannot drift.
 */
const RESTING: { showing: KeyboardEvent | null } = { showing: null };

interface KeyboardEvent {
  endCoordinates?: { screenX: number; screenY: number; width: number; height: number };
}

export function createKeyboardMock(events: DeviceEvents) {
  let { showing } = RESTING;
  const rest = () => {
    showing = RESTING.showing;
  };
  events._observe("keyboardDidShow", (event) => {
    showing = event ?? {};
  });
  events._observe("keyboardDidHide", rest);

  const listeners = ownListeners(events);

  return {
    dismiss: vi.fn(rest),
    addListener: vi.fn((event: string, handler: Function) => listeners.add(event, handler)),
    removeListener: vi.fn(listeners.removeListener),
    removeAllListeners: vi.fn((event: string) => {
      invariant(
        event != null,
        "`NativeEventEmitter.removeAllListener()` requires a non-null argument.",
      );
      events._removeAll(event);
    }),
    isVisible: vi.fn(() => showing !== null),
    metrics: vi.fn(() => showing?.endCoordinates),
    scheduleLayoutAnimation: mockFn(),
    // Test helper: simulate keyboard show/hide
    _show: (height: number = 336) =>
      events._emit("keyboardDidShow", {
        endCoordinates: { screenX: 0, screenY: 844 - height, width: 390, height },
      }),
    _hide: () => events._emit("keyboardDidHide", {}),
    _reset: () => {
      rest();
      listeners.clear();
    },
  };
}
