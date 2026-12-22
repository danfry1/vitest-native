---
"vitest-native": patch
---

**Native engine: a first run with the `threads` pool or `hotRuntime` no longer loads a module empty.** On a cold cache, worker threads could overwrite each other's temporary cache file, so a file's tests failed with errors such as `useThenable is not a function` or `Element type is invalid`, and passed on the next run. No action needed.

Thanks @danniell-anjos for reporting this (#1069).
