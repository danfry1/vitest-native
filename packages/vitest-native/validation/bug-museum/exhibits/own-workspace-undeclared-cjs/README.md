# A workspace library a React Native sibling's compiled CommonJS requires without declaring it is loaded twice

- **Class:** ownership
- **Source:** #881, the compiled form of #692's shape
- **Fixed by:** #881's pull request
- **Needs:** nothing beyond this repository's install

## The bug

`@m/feature` is a workspace package that declares `react-native`, so Node loads it. Its
only runtime entry is built CommonJS, `lib/index.js`, as tsc emits it with
`esModuleInterop`: `const lib = __importStar(require("@m/lib"))`. It does not list `@m/lib`
in its `package.json`. The scan that brings an undeclared workspace library into the
closure (#705) counted a `require()` only as a whole statement or a declaration's
initialiser, so a `require()` inside an interop helper was missed. Node loaded `@m/lib`
through `@m/feature` and Vite evaluated it again for the test's import: two copies of
`src/index.ts`, `src/store.ts` and `src/format.ts`, with separate state. The guard reports
the three files. The source form of the same package (own-workspace-undeclared-import)
already passed.

## Expected behaviour

One copy of each `@m/lib` file, as Jest's single module registry and plain Node give: the
test writes the store and `@m/feature` reads it.
