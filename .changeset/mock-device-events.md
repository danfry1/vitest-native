---
"vitest-native": minor
---

**Behaviour change: under the mock engine, an event from the device now reaches everything that listens for it.**

- `DeviceEventEmitter.emit()` reaches every `NativeEventEmitter` and the built-in APIs. An unhandled Android back press calls `exitApp`.
- Calls React Native refuses now fail: invalid `Linking`, `Share`, `ActionSheetIOS` and `Vibration` arguments, `removeAllListeners()` without an event on `Keyboard` or a `NativeEventEmitter`, and Android-only calls on iOS.
- On iOS `PermissionsAndroid` warns and denies, and `ToastAndroid` warns. `resetAllMocks()` returns to the configured `platform`.

Use `setPlatform("android")` in a test that expects an Android API to work.
