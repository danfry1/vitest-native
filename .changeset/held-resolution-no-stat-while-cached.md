---
"vitest-native": patch
---

Fewer `stat` calls when a package is required again. A repeated `require` of an installed package no longer checks its file on disk while the module is still in `require.cache`, the same as Node. A module deleted from `require.cache` is still checked, so a test that rewrites a file and loads it again still gets the new version.
