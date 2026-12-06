---
"vitest-native": patch
---

**A package reached only as an optional peer has its dependencies compiled again.** Since 0.16.0, a workspace library listing `expo` as an optional peer left Expo's dependencies uncompiled, so every test file importing it failed with `SyntaxError: The requested module '…' does not provide an export named '…'`. A workspace library's optional React Native peers, and an installed package's optional peers that it imports, are followed again. No action needed.

- That link error in an uncompiled dependency now fails with `UNDECLARED_DEPENDENCY_UNCOMPILED` when the file the import resolves to exports the name; a genuinely missing export stays Node's own error.
