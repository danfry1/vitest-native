---
"vitest-native": patch
---

**A cancelled test run under the native engine no longer stalls at exit while workers write Node's compile cache.** Each worker wrote its V8 compile-cache entries as it exited, inside Vitest's pool close, and on a loaded Windows machine that held a cancelled cold run open for several seconds. vitest-native no longer turns the cache on; React Native loads from its precompiled modules. Setting `NODE_COMPILE_CACHE` still turns Node's cache on. Delete `node_modules/.cache/vitest-native/v8`, which is no longer used.
