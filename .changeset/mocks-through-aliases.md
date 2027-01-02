---
"vitest-native": patch
---

**With `experimental.nodeMocks`, a `vi.mock` now reaches an installed package that names the mocked one by an npm alias or a `#` subpath import.** No action needed.

- The alias can be the installed package's own or the project's. Such a package silently got the real module.
