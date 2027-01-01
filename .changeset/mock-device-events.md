---
"vitest-native": minor
---

**Under the mock engine, an event from the device now reaches everything that listens for it.**

- `DeviceEventEmitter.emit()` reaches every `NativeEventEmitter`, and `Keyboard`, `AppState`, `Linking`, `Appearance`, `Dimensions`, `AccessibilityInfo` and, on Android, `BackHandler`.
- `Linking`, `Share`, `ActionSheetIOS`, `Vibration` and `AppState` refuse the arguments React Native refuses.
- On iOS, `PermissionsAndroid` warns and denies, as React Native does.

Use `setPlatform("android")` in a test that expects `PermissionsAndroid` to grant.
