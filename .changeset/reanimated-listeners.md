---
"vitest-native": patch
---

**Reanimated 4.8 and later: `useDerivedValue` follows its shared values again, and `addListener` is called.** From 4.8, Reanimated's own Jest mock gives shared values whose listeners do nothing. vitest-native took them as working, so a derived value kept its first result. No action needed.

- `useSharedValue(() => value)` calls the function for the initial value, as Reanimated does. It gave the function itself.
- `useScrollOffset(ref, offset)` gives the offset passed to it.
- Loading Reanimated for the first time inside a component no longer breaks its next render.
