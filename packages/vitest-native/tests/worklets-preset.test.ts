/**
 * react-native-worklets under the mock engine. Signatures follow the package's own source
 * (src/runtimes.native.ts, src/threads.native.ts, src/memory); each scheduler runs its
 * worklet at once, because a test has one thread.
 */
import { describe, expect, it, vi } from "vitest";
import { worklets } from "../src/presets/worklets.js";

const module = worklets().modules["react-native-worklets"];
const api = module.factory({} as never) as Record<string, any>;
const add = (a: number, b: number) => a + b;

describe("worklets preset under the mock engine", () => {
  it("builds every name it declares, and declares every name it builds", () => {
    const built = Object.keys(api).filter((name) => name !== "__esModule" && name !== "default");
    expect(built.sort()).toEqual([...module.exports].sort());
  });

  it("passes the arguments to a worklet it runs", async () => {
    const runtime = api.createWorkletRuntime("background");
    const worklet = vi.fn(add);
    const calls: Array<() => unknown> = [
      () => api.runOnUI(worklet)(1, 2),
      () => api.scheduleOnUI(worklet, 1, 2),
      () => api.runOnUISync(worklet, 1, 2),
      () => api.runOnUIAsync(worklet, 1, 2),
      () => api.executeOnUIRuntimeSync(worklet)(1, 2),
      () => api.runOnRNSync(worklet, 1, 2),
      () => api.runOnRuntime(runtime, worklet)(1, 2),
      () => api.scheduleOnRuntime(runtime, worklet, 1, 2),
      () => api.runOnRuntimeSync(runtime, worklet, 1, 2),
      () => api.runOnRuntimeAsync(runtime, worklet, 1, 2),
      () => api.scheduleOnRuntimeWithId(4, worklet, 1, 2),
      () => api.runOnRuntimeSyncWithId(4, worklet, 1, 2),
      () => api.runOnRuntimeAsyncWithId(4, worklet, 1, 2),
    ];
    for (const call of calls) {
      worklet.mockClear();
      await call();
      expect(worklet.mock.calls, String(call)).toEqual([[1, 2]]);
    }
    expect(api.runOnUISync(add, 1, 2)).toBe(3);
    expect(api.runOnRNSync(add, 1, 2)).toBe(3);
    expect(api.runOnRuntimeSyncWithId(4, add, 1, 2)).toBe(3);
    await expect(api.runOnRuntimeAsyncWithId(4, add, 1, 2)).resolves.toBe(3);
  });

  it("rejects the promise of an async worklet that throws", async () => {
    const fail = () => {
      throw new Error("from the worklet");
    };
    await expect(api.runOnUIAsync(fail)).rejects.toThrow("from the worklet");
    await expect(api.runOnRuntimeAsync({}, fail)).rejects.toThrow("from the worklet");
  });

  it("creates a synchronizable that holds its value", () => {
    const count = api.createSynchronizable(1);
    count.setBlocking(2);
    count.setBlocking((value: number) => value + 1);
    expect(count.getBlocking()).toBe(3);
    expect(count.getDirty()).toBe(3);
    expect(api.isSynchronizable(count)).toBe(true);
    expect(api.isSynchronizable(1)).toBe(false);
    expect("setDirty" in count).toBe(false);

    const fixed = api.createSynchronizable(1, { fixedType: true });
    fixed.setDirty(5);
    expect(fixed.getBlocking()).toBe(5);
  });

  it("creates a shareable that holds its value", async () => {
    const shared = api.createShareable(api.UIRuntimeId, { n: 1 });
    expect(shared.getSync()).toEqual({ n: 1 });
    shared.setSync({ n: 2 });
    shared.setAsync((value: { n: number }) => ({ n: value.n + 1 }));
    await expect(shared.getAsync()).resolves.toEqual({ n: 3 });
    expect(api.isShareable(shared)).toBe(true);
    expect(api.isShareable({ n: 1 })).toBe(false);
  });

  it("lets a UI worklet read and write a shareable through its value", () => {
    const shared = api.createShareable(api.UIRuntimeId, 1);
    api.scheduleOnUI(() => {
      shared.value += 1;
    });
    expect(shared.getSync()).toBe(2);
    shared.setSync(5);
    expect(shared.value).toBe(5);
  });

  it("applies a shareable's decorators", () => {
    const shared = api.createShareable(api.UIRuntimeId, 1, {
      hostDecorator: (host: any) => Object.assign(host, { double: () => host.value * 2 }),
      guestDecorator: (guest: any) => Object.assign(guest, { reset: () => guest.setSync(0) }),
    });
    expect(shared.double()).toBe(2);
    shared.reset();
    expect(shared.getSync()).toBe(0);
  });

  it("takes a guest decorator that defines value through the get and set methods", () => {
    // As Reanimated's own does (src/mutables.native.ts).
    const shared = api.createShareable(api.UIRuntimeId, 1, {
      guestDecorator: (guest: any) =>
        Object.defineProperty(guest, "value", {
          get: () => guest.getSync(),
          set: (value) => {
            guest.setAsync(value);
          },
        }),
    });
    shared.value = 2;
    expect(shared.value).toBe(2);
    expect(shared.getSync()).toBe(2);
  });

  it("creates runtimes with a name, an id of their own and their initializer run", () => {
    const initializer = vi.fn();
    const first = api.createWorkletRuntime("background", initializer);
    const second = api.createWorkletRuntime({ name: "other", initializer });
    expect(first.name).toBe("background");
    expect(second.name).toBe("other");
    expect(api.createWorkletRuntime().name).toBe("anonymous");
    expect(new Set([1, api.UIRuntimeId, first.runtimeId, second.runtimeId]).size).toBe(4);
    expect(initializer).toHaveBeenCalledTimes(2);
  });

  it("keeps a serializable mapping until it is removed", () => {
    const value = {};
    expect(api.hasSerializableMapping(value)).toBe(false);
    api.setSerializableMapping(value, "packed");
    expect(api.getSerializableMapping(value)).toBe("packed");
    expect(api.hasSerializableMapping(value)).toBe(true);
    api.removeSerializableMapping(value);
    expect(api.hasSerializableMapping(value)).toBe(false);
  });

  it("recognises a function the Worklets Babel plugin compiled", () => {
    expect(api.isWorkletFunction(Object.assign(() => {}, { __workletHash: 1 }))).toBe(true);
    expect(api.isWorkletFunction(() => {})).toBe(false);
  });

  it("names the UI runtime by its kind", () => {
    expect(api.UIRuntimeId).toBe(api.RuntimeKind.UI);
  });
});
