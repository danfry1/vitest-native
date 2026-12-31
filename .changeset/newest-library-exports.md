---
"vitest-native": patch
---

**Presets have what newer keyboard-controller, Screens and Reanimated releases export.** `useKeyboardContext().selection` (keyboard-controller 1.25), `featureFlags.experiment.iosOrientationInheritanceFixEnabled` (Screens 4.27) and, under the mock engine, `SharedTransitionType` (Reanimated 4.8) were `undefined`. Under the mock engine keyboard-controller also gains `KeyboardContext`, `useAnimatedKeyboard`, `KeyboardState` and the corner constants, and its shared values keep a write and call their listeners. The Screens flags for synchronous updates are on from 4.26, as in the package.

Use `resetAllMocks()` from `vitest-native/helpers` between tests that write a keyboard shared value. Under the mock engine, call `useKeyboardContext()` inside a component, as the library requires.
