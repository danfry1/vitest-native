# A library's peer-only expo has two owners

- **Class:** ownership
- **Source:** #977. A React Native library tested in its own repository lists `expo` only in `peerDependencies`, which pnpm installs, and its source imports it.
- **Fixed by:** the pull request that closes #977
- **Needs:** nothing beyond this repository's install

## The bug

A project's own peers were not detection candidates, so the library's `expo` was not detected, and the engine did not install Expo's runtime at setup (#432 installs it only for an `expo` Node compiles). Vite evaluated the library's `import 'expo'` instead, and with it Expo's runtime, mid-run. Its `require()` calls loaded sibling files through Node, so expo's files had two owners. With SDK 58 the runtime then replaced `URL`, `URLSearchParams`, `DOMException` and `TextDecoderStream` under the running tests: a `URL` made before the import was not `instanceof URL` after it.

## Expected behaviour

An installed peer that the project's source imports is detected and walked as a declared dependency is, so Node owns expo, and Expo's runtime is installed once, at setup. A peer the source never imports is not detected, so Expo's runtime is installed only for a project that loads expo (#432).
