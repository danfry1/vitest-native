---
"vitest-native": patch
---

**A package reached only as an optional peer has its dependencies compiled again when something loads it.** Since 0.16.0, a workspace library that lists `expo` as an optional peer and imports it left Expo's own dependencies uncompiled, and every test file importing it failed with a bare `SyntaxError: The requested module '…' does not provide an export named '…'`. An installed optional peer that a reached package imports is now followed as a required one is; one nothing imports still is not. No action needed.

- A link error like that in an uncompiled dependency of an undeclared package now fails with `UNDECLARED_DEPENDENCY_UNCOMPILED`, naming the package and `transform: ['<dependency>']`.
