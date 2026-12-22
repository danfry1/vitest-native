---
"vitest-native": patch
---

**A cache file cut short by a crash is now replaced instead of being reused.** A half-written compiled module failed every run with a syntax error, and a half-written file of the resolved options failed with `CONTEXT_INVALID`, until the file was deleted. A half-written set of precompiled React Native modules, or scan of Expo's native modules, made every run slower. The first run after the upgrade compiles its modules again. No action needed.
