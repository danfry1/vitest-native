---
"vitest-native": minor
---

**Behaviour change: under the mock engine, a disabled component now behaves as it does in React Native.**

- `aria-disabled` and `accessibilityState` stop presses on the components where React Native lets them, and `disabled={false}` wins over both. Disabled components also ignore `longPress` and `pressIn`; a pressable inside one still works. A pressable's own touch handling wins over responder props passed to it.
- `toBeDisabled()` passes for `<Switch disabled />` (on iOS from React Native 0.89). Android's `Switch` host has `enabled` in place of `disabled`. `TouchableHighlight` ignores `aria-disabled` and the other ARIA state props.
- `useVerticalBarEdgeIOS` re-renders on `verticalBarEdgeDidChange`.

Change a test that expects a disabled component's handler to run, or its host to have `pointerEvents: "none"`.
