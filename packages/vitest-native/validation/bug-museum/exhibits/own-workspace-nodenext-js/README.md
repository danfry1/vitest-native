# A Node-owned workspace library's NodeNext `./x.js` import of its own TypeScript

- **Class:** ownership
- **Source:** #978
- **Fixed by:** the pull request that closes #978
- **Needs:** nothing beyond this repository's install

## The bug

`@m/lib` is a TypeScript workspace library written for `"moduleResolution": "NodeNext"`: its
`src/index.ts` imports `./store.js` and `./format.js`, where only `store.ts` and `format.ts`
exist. `@m/feature` declares `react-native`, so Node loads its source and `@m/lib` with it.
The project's config carries the Jest project's `moduleNameMapper`
`'^(\\.{1,2}/.*)\\.js$': '$1'`, migrated to a RegExp `resolve.alias`. Under Jest that mapper
applies to every request, and the suite passes. Here it applied only to imports Vite
resolves, so Node failed on `./store.js` with `Cannot find module './store.js'`.

## Expected behaviour

The alias applies to what Node loads for a project or workspace file as it does to the same
import through Vite. `@m/lib` loads once, and the test writes the store that `@m/feature`
reads.
