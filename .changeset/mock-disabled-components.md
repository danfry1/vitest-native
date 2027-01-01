---
"vitest-native": minor
---

**Under the mock engine, a disabled component now reads and behaves as it does in React Native.** `toBeDisabled()` passes for `<Switch disabled />`, on iOS from React Native 0.89 as the real component does. `TouchableOpacity`, `TouchableHighlight`, `TouchableNativeFeedback` and `Button` no longer fire `onPress` when only `accessibilityState` or `aria-disabled` disables them. `disabled={false}` wins over both. `useVerticalBarEdgeIOS` re-renders on `verticalBarEdgeDidChange`. Change a test that presses such a component and expects its handler to run.
