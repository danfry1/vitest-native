---
"vitest-native": patch
---

**Suites using jest-compat match Jest in more cases when a `__mocks__` file or `jest.mock` applies to an installed package.**

- A package that loads its own file by absolute path gets the real module.
- A `__mocks__` file for a pnpm npm alias applies to the alias's other installed copies.
- A `jest.mock` written as a path applies to requests by path; a request by name gets the `__mocks__` file.

Imports made by modules Node loads need `experimental.nodeMocks`. Change a path-written `jest.mock` to the package name if it should replace that package's `__mocks__` file; otherwise no action needed.
