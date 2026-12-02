---
"vitest-native": minor
---

**Behaviour change: under the hot runtime, an installed package's files are checked on disk once per test file, as under Jest.** Fewer `stat` and read calls per test file. An edit to a file under `node_modules`, or its removal, is seen from the next test file on, not later in the same one. Files outside `node_modules` are still checked on every load.

Move the edit to a setup step or a separate test file if a test rewrites an installed file and loads it again in the same file.
