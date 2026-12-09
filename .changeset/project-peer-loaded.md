---
"vitest-native": minor
---

**Behaviour change: a React Native package listed only in your `peerDependencies` is compiled by Node with your Babel configuration, like a declared dependency, when your source or tests import it.** Before, a library with `expo` only as a peer had its `import 'expo'` evaluated by Vite, so Expo's runtime ran mid-test and replaced `URL`, `URLSearchParams`, `DOMException` and `TextDecoderStream`: a `URL` made before the import was not `instanceof URL` after it. Expo now loads once, in Node. A peer your project never imports, or that only a workspace sibling imports, is unchanged. No action needed.
