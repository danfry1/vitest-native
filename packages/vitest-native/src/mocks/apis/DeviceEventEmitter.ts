import { vi } from "vitest";
import { mockFn } from "../mock-fn.js";

type Listener = (...args: any[]) => unknown;
interface Registration {
  listener: Listener;
  context?: unknown;
}

/** What the other mocks use of the emitter: the parts a test cannot mock away. */
export interface DeviceEvents {
  /** Sends an event as the device would. */
  _emit(event: string, ...args: any[]): void;
  /** Hears an event for as long as the mock lives: no reset or removeAllListeners drops it. */
  _observe(event: string, listener: Listener): void;
  _listen(event: string, listener: Listener, context?: unknown): { remove: () => void };
  _count(event: string): number;
  _removeAll(event?: string): void;
}

/**
 * React Native has one device emitter: native modules send their events to it, and
 * `NativeEventEmitter` and the built-in APIs (Keyboard, AppState, Linking...) listen on
 * it. So does the mock, and an event a test sends here reaches every one of them.
 */
export function createDeviceEventEmitterMock() {
  const registrations = new Map<string, Set<Registration>>();
  const observers = new Map<string, Listener[]>();

  const events: DeviceEvents = {
    _emit: (event, ...args) => {
      observers.get(event)?.forEach((listener) => listener(...args));
      // A copy, as in React Native: a listener removed meanwhile still hears this event.
      for (const { listener, context } of Array.from(registrations.get(event) ?? []))
        listener.apply(context, args);
    },
    _observe: (event, listener) => {
      observers.set(event, [...(observers.get(event) ?? []), listener]);
    },
    _listen: (event, listener, context) => {
      const registration = { listener, context };
      if (!registrations.has(event)) registrations.set(event, new Set());
      registrations.get(event)!.add(registration);
      return { remove: () => void registrations.get(event)?.delete(registration) };
    },
    _count: (event) => registrations.get(event)?.size ?? 0,
    _removeAll: (event) => {
      if (event) registrations.delete(event);
      else registrations.clear();
    },
  };

  return {
    ...events,
    addListener: vi.fn((event: string, listener: Listener, context?: unknown) => {
      const { remove } = events._listen(event, listener, context);
      return { remove: vi.fn(remove) };
    }),
    removeListener: vi.fn((event: string, listener: Listener) => {
      for (const registration of registrations.get(event) ?? [])
        if (registration.listener === listener) registrations.get(event)!.delete(registration);
    }),
    removeAllListeners: vi.fn((event?: string) => events._removeAll(event)),
    removeSubscription: mockFn(),
    emit: vi.fn((event: string, ...args: any[]) => events._emit(event, ...args)),
    listenerCount: vi.fn((event: string) => events._count(event)),
    _reset: () => events._removeAll(),
  };
}

/** One API's own listeners on the device emitter, which its `_reset` can drop together. */
export function ownListeners(events: DeviceEvents) {
  const own = new Map<string, Set<{ listener: Function; remove: () => void }>>();
  const clear = (event: string) => {
    own.get(event)?.forEach(({ remove }) => remove());
    own.delete(event);
  };
  return {
    /** `send` turns the device's event into a call of `listener`. */
    add(event: string, listener: Function, send: Listener = (...args) => listener(...args)) {
      const entry = { listener, remove: events._listen(event, send).remove };
      if (!own.has(event)) own.set(event, new Set());
      own.get(event)!.add(entry);
      return {
        remove: vi.fn(() => {
          entry.remove();
          own.get(event)?.delete(entry);
        }),
      };
    },
    removeListener(event: string, listener: Function) {
      for (const entry of own.get(event) ?? [])
        if (entry.listener === listener) {
          entry.remove();
          own.get(event)!.delete(entry);
        }
    },
    clear: (event?: string) => (event ? [event] : [...own.keys()]).forEach(clear),
  };
}
