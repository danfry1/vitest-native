---
"vitest-native": minor
---

**Mock engine: a package loaded twice, its source by your test and its compiled build by a library's `require` or `import`, is now reported by name.** The copies share no state, so the library's component is not the one your test imports; Jest loads one. To load it once, add the `resolve.alias` the warning prints, so Node loads the build for both. `server.deps.inline` does not help.

- One warning per package per worker, naming both files and the requiring file, if there is one. `reactNative({ ownership: 'error' })` fails the file with `PACKAGE_LOADED_TWICE`.
- Not covered: a package's own files that Vite hands to Node, or that its own files require.
