---
"vitest-native": minor
---

**Under the mock engine, an event from the device now reaches everything that listens for it.**

- `DeviceEventEmitter.emit()` reaches every `NativeEventEmitter` and the built-in APIs. On Android an unhandled back press calls `exitApp`.
- Calls React Native refuses now fail: invalid `Linking`, `Share`, `ActionSheetIOS` and `Vibration` arguments, and on iOS `sendIntent` and `isAccessibilityServiceEnabled`.
- On iOS `PermissionsAndroid` warns and denies. `resetAllMocks()` returns to the configured `platform`, not always iOS.

Use `setPlatform("android")` in a test that expects an Android API to work.
