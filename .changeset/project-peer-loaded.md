---
"vitest-native": minor
---

**Behaviour change: a React Native package your project lists only in `peerDependencies` is compiled by Node with your Babel configuration, as a declared dependency is, when your source imports it.** Before, a library with `expo` only as a peer had its `import 'expo'` evaluated by Vite, so Expo's runtime ran mid-test and replaced `URL`, `URLSearchParams`, `DOMException` and `TextDecoderStream`: a `URL` made before the import was not `instanceof URL` after it. Expo now loads once, in Node. A peer your source never imports is unchanged. No action needed.
