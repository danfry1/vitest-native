import { invariant } from "../apis/invariant.js";
import type { DeviceEvents } from "../apis/DeviceEventEmitter.js";

type Listener = (...args: any[]) => void;
type Subscription = { remove: () => void };

/** The instance surface. Declared because the returned class has a private member, which
 *  an anonymous class's inferred type cannot carry into declaration output (TS4094). */
interface NativeEventEmitterMock {
  addListener(event: string, handler: Listener): Subscription;
  removeAllListeners(event?: string): void;
  emit(event: string, ...args: any[]): void;
  listenerCount(event: string): number;
}

/** React Native's generic `EventEmitter`: each instance has listeners of its own. */
export function createEventEmitterMock(): new (...args: any[]) => NativeEventEmitterMock {
  return class EventEmitter {
    private listeners: Map<string, Set<Listener>> = new Map();

    addListener(event: string, handler: Listener): Subscription {
      if (!this.listeners.has(event)) {
        this.listeners.set(event, new Set());
      }
      this.listeners.get(event)!.add(handler);

      return {
        remove: () => {
          this.listeners.get(event)?.delete(handler);
        },
      };
    }

    removeAllListeners(event?: string): void {
      if (event) {
        this.listeners.delete(event);
      } else {
        this.listeners.clear();
      }
    }

    emit(event: string, ...args: any[]): void {
      this.listeners.get(event)?.forEach((handler) => handler(...args));
    }

    listenerCount(event: string): number {
      return this.listeners.get(event)?.size ?? 0;
    }
  };
}

interface NativeModuleWithEvents {
  addListener?: (event: string) => void;
  removeListeners?: (count: number) => void;
}

/**
 * `NativeEventEmitter`: every instance sends and listens on the one device emitter, and
 * tells its native module how many listeners it has. React Native throws on iOS when it is
 * given no module; the mock does not, so a module a suite never mocked stays harmless.
 */
export function createNativeEventEmitterMock(
  events: DeviceEvents,
): new (...args: any[]) => NativeEventEmitterMock {
  return class NativeEventEmitter {
    private nativeModule: NativeModuleWithEvents | undefined;

    constructor(nativeModule?: NativeModuleWithEvents | null) {
      if (
        typeof nativeModule?.addListener === "function" &&
        typeof nativeModule.removeListeners === "function"
      )
        this.nativeModule = nativeModule;
    }

    addListener(event: string, handler: Listener, context?: unknown): Subscription {
      this.nativeModule?.addListener?.(event);
      const subscription = events._listen(event, handler, context);
      let active = true;
      return {
        remove: () => {
          if (!active) return;
          active = false;
          this.nativeModule?.removeListeners?.(1);
          subscription.remove();
        },
      };
    }

    /** Every listener of the event, whoever added it, as in React Native. */
    removeAllListeners(event?: string): void {
      invariant(
        event != null,
        "`NativeEventEmitter.removeAllListener()` requires a non-null argument.",
      );
      this.nativeModule?.removeListeners?.(events._count(event));
      events._removeAll(event);
    }

    emit(event: string, ...args: any[]): void {
      events._emit(event, ...args);
    }

    listenerCount(event: string): number {
      return events._count(event);
    }
  };
}
