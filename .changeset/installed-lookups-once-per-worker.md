---
"vitest-native": patch
---

**Native engine: a test file looks up the real path and package of each installed file once, instead of once for each part of the engine that asks.** This mostly helps per-file isolation (`hotRuntime: false`). No action needed.

- Only paths under `node_modules` are held, for the life of the worker. Project paths are checked as before.
- A lookup that fails is never held, so a package installed during a run is still found.
