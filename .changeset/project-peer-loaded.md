---
"vitest-native": minor
---

**Behaviour change: a React Native package your project lists only in `peerDependencies` is compiled by Node with your Babel configuration, like a declared dependency, when your source imports it.** Before, a library with `expo` only as a peer had its `import 'expo'` evaluated by Vite, so Expo's runtime ran mid-test and replaced `URL` and other globals. Expo now loads once, in Node. This also applies to a run rooted in the library's example app. A workspace sibling's peers, and peers your source never imports, are unchanged. No action needed.
