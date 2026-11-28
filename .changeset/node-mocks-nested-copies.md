---
"vitest-native": patch
---

**A root `__mocks__` mock now reaches every installed copy of a package, and `jest.mock` and `jest.unmock` apply per copy, as under Jest.** No action needed.

- A nested copy, such as a package's own `multiformats`, was left real. Every copy now gets the mock, through `import` and `require`; a package's own relative import of the mocked file gets the real one.
- A `jest.mock` factory or `jest.unmock` changes only the copy the test file resolves; other copies keep the `__mocks__` file.
- With `experimental.nodeMocks` on, installed packages' imports of a mocked ES-module package or dual `import`/`require` subpath get the mock instead of failing with "its factory is async and has not settled".
