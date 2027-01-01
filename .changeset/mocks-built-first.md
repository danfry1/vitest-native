---
"vitest-native": minor
---

**With `experimental.nodeMocks` or `ownershipModel: 'resolution'`, a partial `vi.mock` with an async factory now reaches the installed packages that read it while they load.** No action needed.

- `vi.mock('expo-constants', async (importOriginal) => …)` applies to `expo-linking` without importing `expo-constants` in the test first. Automocks and `__mocks__` files too. Needs Vitest 5.1.
- A mock made from `{ ...(await importOriginal()) }` no longer gives a compiled ES module the real module.
- A factory that fails is reported with its own error.
