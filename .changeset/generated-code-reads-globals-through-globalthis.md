---
"vitest-native": patch
---

**Native engine: a module that declares a global's name, such as react-native-svg's `class Symbol`, now loads.** Before, code the engine adds to each module it compiles called `Symbol.for` on the module's own class and threw `Symbol.for is not a function`. No action needed.
