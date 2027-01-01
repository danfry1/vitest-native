---
"vitest-native": minor
---

**With `experimental.nodeMocks` or `ownershipModel: 'resolution'`, a partial `vi.mock` with an async factory now reaches the installed packages that read it while they load.** No action needed.

- `vi.mock('expo-constants', async (importOriginal) => …)` applies to `expo-linking` without importing `expo-constants` in the test first. Automocks and `__mocks__` files too. Needs Vitest 5.1.
- Such a factory now runs when a package that depends on the mocked module is imported.
- A mock made from `{ ...(await importOriginal()) }` no longer gives a compiled ES module the real module.
