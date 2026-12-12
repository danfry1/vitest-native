---
"vitest-native": minor
---

**Behaviour change: under the native engine, files Node loads for the project take its `resolve.alias` and `test.alias` as imports do, RegExp and relative entries included.** A Jest project's NodeNext mapper `'^(\\.{1,2}/.*)\\.js$': '$1'`, migrated to a RegExp alias, now reaches TypeScript workspace libraries Node loads. Without it, `Cannot find module './x.js'` for `x.ts` is now `JS_SPECIFIER_FOR_TS_SOURCE`, naming that remedy. To keep the old match for overlapping aliases, list the longer `find` first.

- As in Vite, the first matching alias applies, so overlapping string aliases follow the listed order, not the longest match. `jest.requireActual` too.
- Not covered: aliases with a custom resolver or a function replacement.
