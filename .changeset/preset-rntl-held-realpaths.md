---
"vitest-native": patch
---

**Native engine: the Skia and Reanimated presets, the native module scan and the React Native Testing Library hooks look up an installed file's real path once per worker.** They now share the answer the rest of the engine uses. No action needed.
