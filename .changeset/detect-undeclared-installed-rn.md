---
"vitest-native": patch
---

**Under the native engine, a package imported without being listed in dependencies is now one module, not two.** Vite loaded such an installed React Native package, or a workspace library a React Native package imports, and Node loaded it again. Each copy kept its own state, and the `SOURCE_EVALUATED_TWICE` guard reported its files. List the package in `dependencies` to make the dependency explicit.

- Installed React Native packages are found whether or not they are listed; the list is rebuilt after an install.
- A workspace library is covered when it is imported unconditionally (a top-level `import`, `export … from` or `require()`). With `diagnostics` on, the run names each such import.
