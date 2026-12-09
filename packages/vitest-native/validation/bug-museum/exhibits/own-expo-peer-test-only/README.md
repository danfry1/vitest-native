# A peer that only a library's tests import has two owners

- **Class:** ownership
- **Source:** #998. A React Native library tested in its own repository lists `expo` only in `peerDependencies`, which pnpm installs. Its source never imports expo; its tests do.
- **Fixed by:** #998's pull request
- **Needs:** nothing beyond this repository's install

## The bug

Detection runs when the config is read, and #995 counts a project's peer only when the project's source imports it. A peer that only the tests import was not detected, so the engine did not install Expo's runtime at setup. Vite evaluated the test's `import('expo')` instead, and with it Expo's runtime, mid-test. With SDK 58 that replaced `URL`, `URLSearchParams`, `DOMException` and `TextDecoderStream` under the running test.

## Expected behaviour

The same as when expo is a devDependency: an installed peer that a test file or a setup file Vitest runs imports is detected, Node owns expo, and Expo's runtime is installed once, at setup. A peer imported only by files the run does not load (a config plugin, `metro.config.js`) is not detected (#432).
