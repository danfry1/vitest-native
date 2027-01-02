---
"vitest-native": patch
---

**With `experimental.nodeMocks`, a `vi.mock` now reaches an installed package that names the mocked one by an npm alias or a `#` subpath import.** No action needed.

- Such a package silently got the real module from `require`.
