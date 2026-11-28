---
"vitest-native": patch
---

**A root `__mocks__` mock reaches every installed copy of a package, and `jest.mock` and `jest.unmock` apply per copy, as under Jest.** No action needed.

- A nested copy, such as `multiformats`, gets the mock through `import` and `require`; a package's own relative import of its mocked file stays real.
- A `jest.mock` factory or `jest.unmock` changes only the copy the test file resolves; other copies, workspace links included, keep the `__mocks__` file.
- Under `experimental.nodeMocks`, installed packages' imports of a mocked ES-module package or dual `import`/`require` subpath get the mock instead of "its factory is async and has not settled". An unsettled factory fails such an import by name and advises once.
