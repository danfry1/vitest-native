---
"vitest-native": patch
---

**A workspace library that a React Native workspace package requires from CommonJS without listing it in its dependencies is now one module, not two.** The scan that finds such a library missed forms such as `module.exports = { a: require(…) }`, `__importDefault(require(…))` and `import x = require(…)`, so `SOURCE_EVALUATED_TWICE` reported its files. No action needed.

- **Counted:** a `require()` in call or `new` arguments, assignments, member accesses, object values, computed keys and spreads, array elements, unary and binary operands, template literals, tagged templates, and a function called on the spot.
- **Not counted:** one inside `if`, `?:`, `&&`, `||`, `??` or their `=` forms, an optional call, any other function or getter, an async or generator function, or `import type`.
