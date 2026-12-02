---
"vitest-native": patch
---

**Reanimated preset: the corrected hooks, such as `useSharedValue`, no longer hide an error from React inside a render.** They still answer outside a render, as Reanimated's own Jest mock does. No action needed.

- Outside a render now means only where React cannot run a hook: before any render, between renders, or in an effect, event handler or class component.
