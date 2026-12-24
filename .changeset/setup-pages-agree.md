---
"vitest-native": patch
---

**`vitest-native init` writes the config the setup pages show.** It, and `init --jest-compat`, no longer set `test.environment: 'node'`, which is Vitest's default. No action needed.
