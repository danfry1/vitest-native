import type { Preset } from "../types.js";
import { builtInPreset } from "./built-in.js";
import { libraryMockModule } from "./library-mock.js";
import { WORKLETS_MOCK } from "../preset-map.js";

// react-native-worklets is reanimated's low-level runtime (and is imported directly
// by apps, e.g. `import { scheduleOnUI } from 'react-native-worklets'`).
//
// Under the native engine the module is worklets' own Jest mock
// (`lib/module/mock.js`), as a Jest suite installs it with
// `jest.mock('react-native-worklets', () => require('react-native-worklets/lib/module/mock'))`,
// served from the library registry. Reanimated's own mock runs over it, and an app's
// import and require of the package both get it, so there is one worklets.
//
// Under the mock engine, and for a worklets without that mock, the module below
// serves: a self-contained mock modelled on worklets' own WorkletAPI, whose schedulers
// run their worklet synchronously, as worklets' mock does.

// Mirrors worklets' RuntimeKind enum (lib/module/runtimeKind.js). Tests run on
// the React Native runtime.
const RuntimeKind = { ReactNative: 1, UI: 2, Worker: 3 } as const;

const NOOP = () => {};
const ID = <T>(value: T): T => value;

// createSerializable's variants by type, from worklets 0.15.
const SERIALIZABLES = [
  "Array",
  "ArrayBuffer",
  "ArrayBufferView",
  "BigInt",
  "Boolean",
  "Error",
  "HostObject",
  "Map",
  "Null",
  "Number",
  "Object",
  "RegExp",
  "RemoteFunction",
  "Set",
  "String",
  "Undefined",
  "Worklet",
].map((type) => `createSerializable${type}`);

const flagged = (flag: string) => (value: any) =>
  typeof value === "object" && value !== null && !!value[flag];

const next = (update: any, value: any) => (typeof update === "function" ? update(value) : update);

/**
 * A shareable lives on one runtime, where its value is `.value`; another runtime goes through
 * the get and set methods. A test has one runtime, so the one object has both.
 */
function createShareable(
  _hostRuntimeId: number,
  initial: unknown,
  config: { hostDecorator?: Function; guestDecorator?: Function } = {},
) {
  let shareable: any = {
    isHost: false,
    __shareableRef: true,
    value: initial,
    getAsync: async () => shareable.value,
    getSync: () => shareable.value,
    setAsync: (update: unknown) => shareable.setSync(update),
    setSync: (update: unknown) => {
      shareable.value = next(update, shareable.value);
    },
  };
  if (config.hostDecorator) shareable = config.hostDecorator(shareable);
  if (config.guestDecorator) shareable = config.guestDecorator(shareable);
  return shareable;
}

function createSynchronizable(initial: unknown, config?: { fixedType?: boolean }) {
  let value = initial;
  const get = () => value;
  const set = (update: unknown) => {
    value = next(update, value);
  };
  return {
    __synchronizableRef: true,
    getDirty: get,
    getBlocking: get,
    setBlocking: set,
    lock: NOOP,
    unlock: NOOP,
    ...(config?.fixedType ? { setDirty: set } : {}),
  };
}

export function worklets(): Preset {
  return builtInPreset({
    name: "worklets",
    modules: {
      "react-native-worklets": libraryMockModule(WORKLETS_MOCK, {
        exports: [
          "runOnJS",
          "runOnUI",
          "runOnUIAsync",
          "runOnUISync",
          "runOnRNSync",
          "scheduleOnRN",
          "scheduleOnUI",
          "runOnRuntime",
          "runOnRuntimeAsync",
          "runOnRuntimeAsyncWithId",
          "runOnRuntimeSync",
          "runOnRuntimeSyncWithId",
          "scheduleOnRuntime",
          "scheduleOnRuntimeWithId",
          "executeOnUIRuntimeSync",
          "createWorkletRuntime",
          "abortWorkletRuntime",
          "getCurrentThreadId",
          "getUIRuntimeHolder",
          "getUISchedulerHolder",
          "isBundleModeEnabled",
          "getRuntimeKind",
          "isRNRuntime",
          "isUIRuntime",
          "isWorkerRuntime",
          "isWorkletRuntime",
          "RuntimeKind",
          "makeShareable",
          "makeShareableCloneRecursive",
          "makeShareableCloneOnUIRecursive",
          "isShareable",
          "isShareableRef",
          "createShareable",
          "shareableMappingCache",
          "createSerializable",
          ...SERIALIZABLES,
          "isSerializableRef",
          "registerCustomSerializable",
          "serializableMappingCache",
          "getSerializableMapping",
          "hasSerializableMapping",
          "removeSerializableMapping",
          "setSerializableMapping",
          "createSynchronizable",
          "isSynchronizable",
          "getStaticFeatureFlag",
          "getDynamicFeatureFlag",
          "setDynamicFeatureFlag",
          "callMicrotasks",
          "toggleSlowAnimationsOnUIRuntime",
          "isWorkletFunction",
          "WorkletsModule",
          "UIRuntimeId",
        ],
        factory: () => {
          // Schedulers execute the worklet immediately on the current thread —
          // there is no separate UI runtime under test.
          const runOnJS = (fn: Function) => fn;
          const runOnUI = (fn: Function) => fn;
          // Direct call form: `runOnUIAsync(worklet, ...args)` returns a Promise
          // (unlike `runOnUI(worklet)(...args)`, which is curried).
          const runOnUIAsync = async (worklet: Function, ...args: any[]) => worklet(...args);
          const call = (worklet: Function, ...args: any[]) => worklet(...args);
          // The same calls for a runtime, which comes first.
          const callOn = (_runtime: unknown, worklet: Function, ...args: any[]) => worklet(...args);
          const callOnAsync = async (_runtime: unknown, worklet: Function, ...args: any[]) =>
            worklet(...args);
          // The React Native runtime is 1 and the UI runtime 2.
          let lastRuntimeId: number = RuntimeKind.UI;
          const createWorkletRuntime = (
            nameOrConfig?: string | { name?: string; initializer?: () => void },
            initializer?: () => void,
          ) => {
            const config =
              typeof nameOrConfig === "string" ? { name: nameOrConfig, initializer } : nameOrConfig;
            config?.initializer?.();
            return { name: config?.name ?? "anonymous", runtimeId: ++lastRuntimeId };
          };
          const serializableMappings = new Map<unknown, unknown>();
          const uiRuntime = {};
          const uiScheduler = {};

          const api: Record<string, any> = {
            __esModule: true,

            // Scheduling
            runOnJS,
            runOnUI,
            runOnUIAsync,
            runOnUISync: call,
            runOnRNSync: call,
            scheduleOnRN: call,
            scheduleOnUI: call,
            runOnRuntime: (_runtime: unknown, worklet: Function) => worklet,
            runOnRuntimeAsync: callOnAsync,
            runOnRuntimeAsyncWithId: callOnAsync,
            runOnRuntimeSync: callOn,
            runOnRuntimeSyncWithId: callOn,
            scheduleOnRuntime: callOn,
            scheduleOnRuntimeWithId: callOn,
            executeOnUIRuntimeSync: ID,
            callMicrotasks: NOOP,
            toggleSlowAnimationsOnUIRuntime: () => false,

            // Runtimes
            createWorkletRuntime,
            abortWorkletRuntime: () => false,
            getCurrentThreadId: () => "0",
            getUIRuntimeHolder: () => uiRuntime,
            getUISchedulerHolder: () => uiScheduler,
            isBundleModeEnabled: () => false,
            getRuntimeKind: () => RuntimeKind.ReactNative,
            RuntimeKind,
            isRNRuntime: () => true,
            isUIRuntime: () => false,
            isWorkerRuntime: () => false,
            isWorkletRuntime: () => false,
            UIRuntimeId: RuntimeKind.UI,

            // Serializables are their own values in tests. A shareable and a synchronizable
            // hold one.
            makeShareable: ID,
            makeShareableCloneRecursive: ID,
            makeShareableCloneOnUIRecursive: ID,
            createShareable,
            isShareable: flagged("__shareableRef"),
            isShareableRef: () => true,
            shareableMappingCache: new Map(),
            createSerializable: ID,
            ...Object.fromEntries(SERIALIZABLES.map((name) => [name, ID])),
            isSerializableRef: ID,
            registerCustomSerializable: NOOP,
            serializableMappingCache: serializableMappings,
            getSerializableMapping: (value: object) => serializableMappings.get(value),
            hasSerializableMapping: (value: object) => serializableMappings.has(value),
            removeSerializableMapping: (value: object) => void serializableMappings.delete(value),
            setSerializableMapping: (value: object, mapping: unknown) =>
              void serializableMappings.set(value, mapping),
            createSynchronizable,
            isSynchronizable: flagged("__synchronizableRef"),

            // Feature flags
            getStaticFeatureFlag: () => false,
            getDynamicFeatureFlag: () => false,
            setDynamicFeatureFlag: NOOP,

            // The mark the Worklets Babel plugin leaves.
            isWorkletFunction: (value: any) => typeof value === "function" && !!value.__workletHash,
            WorkletsModule: {},
          };
          api.default = api;
          return api;
        },
      }),
    },
  });
}
