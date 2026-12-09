---
"vitest-native": minor
---

**Behaviour change: the navigation preset's `useNavigation()`, `useRoute()` and `useTheme()` now throw outside a render, as React Navigation's own hooks do, instead of returning a default.** Change a test that calls one as a plain function to call it inside a component or through `renderHook` from `@testing-library/react-native`: `const { result } = await renderHook(() => useNavigation())`.

- An error from React inside a render now propagates. The default used to hide it: with a second copy of React, `useTheme()` returned `DefaultTheme`, and the test failed later with `Unable to find an element`.
