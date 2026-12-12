---
"vitest-native": patch
---

**Native engine: a test file looks up each installed file's real path and package, and each package's directory, once, not once per part of the engine that asks.** This mostly helps per-file isolation (`hotRuntime: false`). No action needed.

- A newly seen installed file costs one filesystem check, worked out from its directory's real path, instead of one per path segment.
- Only `node_modules` paths are held, and only by a test worker, for its life. The process running Vitest holds none, so watch mode sees a reinstalled package.
- A real-path lookup that fails is never held, so a file installed later in the run is still found.
