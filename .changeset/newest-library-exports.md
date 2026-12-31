---
"vitest-native": patch
---

**Presets have what newer keyboard-controller, Screens and Reanimated releases export.** `useKeyboardContext().selection` (keyboard-controller 1.25), `featureFlags.experiment.iosOrientationInheritanceFixEnabled` (Screens 4.31) and, under the mock engine, `SharedTransitionType` (Reanimated 4.8) were `undefined`. Under the mock engine keyboard-controller also gains `KeyboardContext`, `useAnimatedKeyboard`, `KeyboardState` and the corner constants, and its shared values keep a write and call their listeners.

No action is needed. Under the mock engine `useKeyboardContext()` now reads React context, so call it inside a component, as the library requires.
