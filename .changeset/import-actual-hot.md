---
"vitest-native": patch
---

**With the hot runtime and `experimental.nodeMocks`, `vi.importActual` no longer returns the mock of a package mocked with `vi.mock` that nothing had loaded yet.** No action needed.

- It returned the mock, or failed with `MOCK_NOT_SEEN_BY_NODE`, when it was the first load of a mocked CommonJS package.
- Which mocks an installed package gets no longer depends on which test file loaded it first.
