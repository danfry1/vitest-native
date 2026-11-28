---
"vitest-native": minor
---

**On a cold cache, the native engine no longer compiles React Native inside your tests: `registryBuild` now defaults to `'wait'`.** No action needed; `reactNative({ registryBuild: 'background' })` keeps the previous behaviour.

- React Native's precompiled modules are built before the first test file starts, so every file uses them. Under `'background'`, the first files compiled it inside their tests and could reach `testTimeout`.
- Same-platform projects share one build; if it fails, each falls back to per-file loading without compiling again.
- A wait over 5 s prints one line to stderr; a build that hangs falls back to per-file loading after 120 s. Warm runs, CI runs and the hot runtime are unchanged.

Thanks @YevheniiKotyrlo for the report and the side-by-side reproduction (#873).
