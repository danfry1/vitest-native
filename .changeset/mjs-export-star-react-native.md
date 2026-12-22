---
"vitest-native": patch
---

**Under the native engine, a compiled library that does `export * from "react-native"` passes on React Native's exports.** They were `undefined` when a test imported them from the library. No action needed.
