---
"vitest-native": patch
---

**Native engine: requiring an installed package again from the same directory no longer checks its file on disk while the module is still in `require.cache`.** Node answers that require from its cache too. No action needed.

- A require from another directory, and `require.resolve`, still check the file, as in Node.
- A file removed while cached now loads from cache when the directory that first loaded it requires it again, as in Node. A `require.resolve` from that directory first, or a reload from another directory, still checks the disk, as before.
- A module deleted from `require.cache` is checked again, so a rewritten file loads its new version.
