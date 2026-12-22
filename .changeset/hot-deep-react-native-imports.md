---
"vitest-native": patch
---

**With `hotRuntime`, a test that imports a `react-native/Libraries/…` path gets the running file's module, not the previous file's.** Listeners stayed attached across files, and events React Native emitted were not heard. ES module libraries the project does not declare were affected too. No action needed.
