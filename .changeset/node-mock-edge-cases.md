---
"vitest-native": patch
---

**Suites using `experimental.nodeMocks` match Jest in more cases when a `__mocks__` file or `jest.mock` applies to an installed package.** A package that loads its own file by absolute path or `file:` URL gets the real module, as it does for a relative path. A `__mocks__` file for a package installed under an npm alias by pnpm applies to the other installed copies of that alias. A mock of an import-only subpath applies when Node runs without `require(esm)`, or when the package's `exports` target has an empty path segment. `MOCK_NOT_SEEN_BY_NODE` names the mock as you wrote it, and says whether the module was imported or required. No action needed.
