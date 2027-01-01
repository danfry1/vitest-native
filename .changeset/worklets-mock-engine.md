---
"vitest-native": minor
---

**Behaviour change: under the mock engine, `react-native-worklets` has every function the package exports, and its shareables, synchronizables and runtimes work.**

- `createSynchronizable()` and `createShareable()` return an object that holds the value, as in the package. They returned their first argument, so `getBlocking()` and `getSync()` failed.
- `runOnRuntime()` and `scheduleOnRuntime()` run the worklet, and `runOnUISync()` passes its arguments to it.
- `isWorkletFunction()` is true for a function the Worklets Babel plugin compiled, `isShareable()` and `isSynchronizable()` for theirs, and `UIRuntimeId` is `2`.

Change a test that expects the old results, such as `UIRuntimeId` being `1`.
