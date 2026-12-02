---
"vitest-native": patch
---

**Hot runtime: within one test file, an installed package's file is checked on disk once, not on every load.** Fewer `stat` and read calls per test file. No action needed.

- Each test file still checks again, so a package changed between test files is seen.
- Files outside `node_modules` are still checked on every load, so a test that rewrites its own fixture gets the new content.
