---
"vitest-native": minor
---

**Behaviour change: a React Native package your project lists only in `peerDependencies` is compiled by Node, like a declared dependency, when your source, tests or setup files load it.** Before, Vite evaluated a peer-only `expo`, so Expo's runtime ran mid-test and replaced `URL`. No action needed.

- A test loads a peer by importing it (also `jest.requireActual`, `vi.importActual`, and their mock forms), or through an installed package whose code imports it: `react-native-gesture-handler` loads `react-native`.
- This also applies to a run rooted in the library's example app.
- Not covered: a workspace sibling's peers, a peer another package lists but never imports, and peers only `vi.mock`, a config plugin or `metro.config.js` names.
