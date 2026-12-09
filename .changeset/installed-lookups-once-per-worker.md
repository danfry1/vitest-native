---
"vitest-native": patch
---

**Native engine: a test file looks up the real path and package of each installed file once, instead of once for each part of the engine that asks.** This mostly helps per-file isolation (`hotRuntime: false`). No action needed.

- A newly seen installed file costs one filesystem check, worked out from its directory's real path, instead of one per path segment.
- Only `node_modules` paths are held, for the life of the worker. Project paths are checked as before.
- A real-path lookup that fails is never held, so a file installed later in the run is still found.
