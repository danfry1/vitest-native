---
"vitest-native": patch
---

With `hotRuntime`, an `import` from `react-native/Libraries/…`, or of React Native by an ES module library, no longer returns the previous test file's module. Listeners stayed attached across files, and events React Native emitted were not heard.
