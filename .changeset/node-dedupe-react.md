---
"vitest-native": minor
---

**Behaviour change: under the native engine, an installed package with its own copy of React now gets the React your tests render with.** Node used each package's nearest copy, so a package that nests React, such as a `use-sync-external-store` shim, ran its hooks against a React the renderer never set up. Node's `require` and `import` now serve React, `react-is` and the test renderers as one copy, the one `react-native` resolves, as Vite already did. `init` and `migrate` write the same `resolve.dedupe` list.

Install one copy of `react` if the run now fails with `PRESET_REACT_MISMATCH`: the project or React Native Testing Library resolves another copy. With one copy, nothing changes.
