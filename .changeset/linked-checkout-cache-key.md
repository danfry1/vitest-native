---
"vitest-native": patch
---

**Fixed: with vitest-native linked or in a workspace, a rebuilt `dist/` no longer gets transforms cached by the earlier build.** Vitest's module cache key now covers the code the plugin runs when the package is outside `node_modules`, where a rebuild keeps the version: `dist/`, or `src/` when a config loads the plugin from source. No action needed. A package-manager install keeps the same key, so reinstalling the same version reuses its cache.
