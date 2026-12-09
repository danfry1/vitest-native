---
"vitest-native": patch
---

**Native engine: a module that binds a global's name, such as react-native-svg's `class Symbol` or its own `globalThis`, now loads.** Before, code the engine adds to each module read globals by name in the module's own scope, and threw `Symbol.for is not a function` there. That code now gets what it needs from modules vitest-native serves, and the module's own bindings stay exactly as written. No action needed.
