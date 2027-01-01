---
"vitest-native": patch
---

**Under the mock engine, `react-native-worklets` has every function the package exports, and those that failed when called now work.**

- `createSynchronizable()` and `createShareable()` return an object that holds the value. They returned their first argument, so `getBlocking()` and `getSync()` were not functions.
- `runOnRuntime()` and `scheduleOnRuntime()` run the worklet, and `runOnUISync()` passes its arguments to it.
- `isWorkletFunction()`, `isShareable()` and `isSynchronizable()` recognise such values, and `UIRuntimeId` is `2`.

No action needed.
