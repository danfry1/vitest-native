---
"vitest-native": minor
---

**Behaviour change: a React Native package your project lists only in `peerDependencies` is compiled by Node, like a declared dependency, when your source, tests or setup files import it.** Before, Vite evaluated a peer-only `expo`, so Expo's runtime ran mid-test and replaced `URL`. No action needed.

- A peer your tests load through another package counts: tests importing `react-native-gesture-handler` load `react-native`, so the packages they import are detected as when it is declared.
- This also applies to a run rooted in the library's example app.
- Not covered: a workspace sibling's peers, and peers imported only by files the run never loads (a config plugin, `metro.config.js`) or only by `vi.mock`.
