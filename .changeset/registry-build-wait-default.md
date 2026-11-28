---
"vitest-native": minor
---

**Behaviour change: on a cold cache, the native engine builds React Native's precompiled modules before the first test file, as `registryBuild` now defaults to `'wait'`.** No action needed; `reactNative({ registryBuild: 'background' })` keeps the previous behaviour.

- Under `'background'`, the first files compiled React Native inside their tests and could reach `testTimeout`.
- Projects for the same platform share one build; different platforms build separately. If a build fails, each project falls back to per-file loading without compiling again.
- A wait over 5 s prints one line to stderr; a build that hangs falls back to per-file loading after 120 s. Warm runs, CI runs and the hot runtime are unchanged.

Thanks @YevheniiKotyrlo for the report and the side-by-side reproduction (#873).
