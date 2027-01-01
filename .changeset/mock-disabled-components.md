---
"vitest-native": minor
---

**Under the mock engine, a disabled component now reads and behaves as it does in React Native.** `toBeDisabled()` passes for `<Switch disabled />`, on iOS from React Native 0.89 as the real component does. `TouchableOpacity`, `TouchableNativeFeedback` and `Button` no longer fire `onPress` when only `aria-disabled` or `accessibilityState` disables them, nor does `TouchableHighlight` for `accessibilityState`. `disabled={false}` wins over both. A pressable inside a disabled one still works, and the host no longer gets `pointerEvents: "none"`. `TouchableHighlight` ignores the ARIA state props (`aria-disabled` and the like), as React Native's does. `useVerticalBarEdgeIOS` reads the edge when it mounts and on `verticalBarEdgeDidChange`.

Change a test that expects such a component's handler to run. On `TouchableHighlight`, use `accessibilityState`.
