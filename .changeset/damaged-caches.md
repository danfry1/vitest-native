---
"vitest-native": patch
---

**A cache file damaged by a crash is now replaced instead of being reused.** A damaged file of the resolved options failed every run with `CONTEXT_INVALID` until it was deleted. Damaged precompiled React Native modules, or a damaged scan of Expo's native modules, made every run slower. No action needed.
