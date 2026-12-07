---
"vitest-native": patch
---

**Native engine: requiring an installed package again from the same directory no longer checks its file on disk while the module is still in `require.cache`.** Node answers that require from its own cache too. No action needed.

- A require from another directory, and `require.resolve`, still check the file, as Node does.
- If the installed file is removed while its module is still cached, a require from the directory that first loaded it gets the cached module, as in plain Node. Before, the engine resolved it again.
- A module deleted from `require.cache` is checked again, so a test that rewrites a file and loads it again still gets the new version.
