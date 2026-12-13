---
"vitest-native": patch
---

**Fixed: with vitest-native linked or in a workspace, a rebuilt `dist/` no longer gets transforms cached by the earlier build.** Vitest's module cache key now covers the built code when the package runs from outside `node_modules`, where a rebuild keeps the version. No action needed. A package-manager install keeps the same key, so reinstalling the same version reuses its cache.
