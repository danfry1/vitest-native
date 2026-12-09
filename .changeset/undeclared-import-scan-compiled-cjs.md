---
"vitest-native": patch
---

**A workspace library that a React Native workspace package loads from compiled CommonJS, without listing it in its dependencies, is now one module, not two.** The scan that finds such a library read only `import`, `export … from` and plain `require()` statements, so a package whose built output reaches the library through `module.exports = require(…)`, `exports.x = require(…)`, tsc's `__importDefault(require(…))` or Babel's `_interopRequireDefault(require(…))`, or through TypeScript's `import x = require(…)`, still loaded it twice and the `SOURCE_EVALUATED_TWICE` guard reported its files. These forms now count too. A `require()` inside a condition or a function still does not.
No action needed.
