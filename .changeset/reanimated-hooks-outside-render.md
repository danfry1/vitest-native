---
"vitest-native": patch
---

**Reanimated preset: the corrected hooks, such as `useSharedValue`, no longer catch an error from React inside a render.** They still answer outside a render, as Reanimated's own Jest mock does. No action needed.

- Outside a render now means only where React cannot run a hook: before any render, between renders, or in an effect, event handler or class component.
- Not covered: a second copy of React still gets a fresh value on each call. The native engine refuses one resolved from another path with `PRESET_REACT_MISMATCH`.
