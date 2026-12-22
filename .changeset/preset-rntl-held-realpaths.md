---
"vitest-native": patch
---

**The Skia and Reanimated presets and the React Native Testing Library hooks look up an installed file's real path once per worker.** They now share the answer the rest of the engine uses, so they cannot disagree with it after a package is reinstalled during a run. No action needed.
