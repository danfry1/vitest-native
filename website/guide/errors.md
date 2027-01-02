# Error Codes

Errors vitest-native raises start with `[vitest-native]`, and most carry a `code`. The message says what went wrong and how to fix it; this page adds the common causes. Paste the message below to find its entry, or, in your own `try`/`catch`, read `error.code`. (Vitest's reporter shows the message but not the code.)

<script setup>
import ErrorFinder from '../.vitepress/theme/components/ErrorFinder.vue'
</script>

<ErrorFinder />

## Configuration

### `INVALID_OPTION` {#INVALID_OPTION}

An option has the wrong type or value. Most messages read `"<option>" must be …` and name what the option accepts, or `"<option>" accepts only …` and list the keys it takes. One option can also rule out another: `hotRuntime.freshRuntime` needs `hotRuntime.esmGeneration`, `hotRuntime.allowUnboundedMemory` cannot be combined with `mode: 'auto'`, and `experimental.ownershipModel: 'resolution'` cannot run with `experimental.nodeMocks: false`. It is also raised for:

- a preset factory passed without calling it (`presets.reanimated` instead of `presets.reanimated()`), or a preset object that is not the one its factory returned, such as a copy;
- a preset module listed by path that does not exist, could not be imported, default-exports an async function or something that is not a preset, declares a module without a factory and exports, lists an export that is not a valid name, or names its preset after a built-in preset or another preset module's;
- function values in [`mocks`](/guide/plugin-options#mocks), which cannot be transferred to Vitest's worker processes;
- an `ownership.allow` entry that covers the whole project, or an alias `experimental.ownershipModel` cannot apply in Node's loaders;
- a hot runtime state manifest entry without `capture()`, `restore()` and `verify()`;
- a `jestMockTransform({ modulePathIgnorePatterns })` entry that is not a valid regular expression.

See [Plugin Options](/guide/plugin-options).

### `UNKNOWN_OPTION` {#UNKNOWN_OPTION}

A `hotRuntime` or `metroConfig` options object has a key vitest-native does not know. The message lists the valid keys, and for `hotRuntime` suggests the closest one.

### `UNSUPPORTED_NODE` {#UNSUPPORTED_NODE}

The Node running Vitest is one vitest-native does not support: older than 22.22.3 on Node 22 or 24.12.0 on Node 24, or an end-of-life line such as 20, 23 or 25. Earlier releases of 22 and 24 lack the module hooks the native engine loads React Native through, so an update within your Node major is enough; otherwise use Node 26 or later. It also fires when a runtime reports a supported Node version but has no `module.registerHooks` (Bun, for example): run Vitest with Node. See the [requirements](/guide/install#requirements).

### `MOCKS_REQUIRE_MOCK_ENGINE` {#MOCKS_REQUIRE_MOCK_ENGINE}

`mocks` was set while the native engine runs. It applies only to the mock engine, because the native engine runs the real `react-native` module. Use `vi.mock('react-native', …)` in a setup file or [`mockNativeModule`](/guide/helpers#mocknativemodule-name-impl) instead, or set `engine: 'mock'`. See [Mocking](/guide/mocking).

### `ENGINE_REQUIRES_BABEL` {#ENGINE_REQUIRES_BABEL}

`engine: 'native'` was requested, but `react-native`, a React Native Babel preset (`@react-native/babel-preset`, or else Expo's own) or `@babel/core` does not resolve from the project. React Native and Expo apps ship all three; install what the message lists as missing, or use `engine: 'auto'` to fall back to the mock engine. See [Installation](/guide/install).

### `UNSUPPORTED_PEER` {#UNSUPPORTED_PEER}

An installed peer is outside the supported range (Vitest, Vite, React or React Native Testing Library), or a package a feature needs is missing, such as `@vitest/coverage-v8` for v8 coverage (install it at the same version as `vitest`) or React Native's asset registry. The message lists each problem. See the [requirements](/guide/install#requirements); `vitest-native doctor` checks them.

### `UNSUPPORTED_POOL` {#UNSUPPORTED_POOL}

The native engine, or the Skia preset, was asked to run on a VM pool (`vmThreads` or `vmForks`). React Native loads through Node's module hooks, which a VM pool's context does not use. Use `threads` (the default) or `forks`, or `engine: 'mock'`, which needs no hooks; for Skia alone, `presets: { skia: false }` also works.

### `INLINE_BREAKS_OWNERSHIP` {#INLINE_BREAKS_OWNERSHIP}

A Vitest `server.deps.inline` setting (`true`, or a list naming React Native packages) pulls React Native packages into Vite while the native engine loads them through Node, so one package could load twice with separate state. Remove the overlapping inline rule; to compile an untranspiled package, use [`transform`](/guide/mocking#packages-that-ship-untranspiled-source) instead.

### `MODULE_OWNER_CONFLICT` {#MODULE_OWNER_CONFLICT}

Vite was asked to transform a file the native engine loads through Node, which would create a second copy of that module. The message names the file and the reason. Remove the inline or `noExternal` rule that claimed it; React Native source packages belong in [`transform`](/guide/plugin-options#transform).

### `SHARED_VITE_SERVER` {#SHARED_VITE_SERVER}

A Vitest project shares a Vite server with one that has vitest-native's config, so React Native's setup would not run for it. Give the project its own `root`, or set `test.sharedViteServer: false` in the top-level config.

### `VITEST_TWIN_INSTANCE` {#VITEST_TWIN_INSTANCE}

Two copies of Vitest are installed, and part of the run loads the one that is not running the tests, so every test file would fail. The message shows both paths. Install one Vitest version that both resolve (dedupe it in the workspace).

### `METRO_CONFIG_LOAD_FAILED` {#METRO_CONFIG_LOAD_FAILED}

With [`metroConfig`](/guide/plugin-options#metroconfig) on, the project's Metro config could not be loaded. Fix the Metro config, point at it with `metroConfig: { configFile: '…' }` when it is outside the project root, or set `metroConfig: false`.

### `METRO_PROFILE_INVALID` {#METRO_PROFILE_INVALID}

With `metroConfig` on, the loaded Metro config has no usable `resolver.sourceExts` or `resolver.assetExts` arrays (for example an empty or non-string extension). Check those fields in the Metro config.

### `CONTEXT_INVALID` {#CONTEXT_INVALID}

The plugin's description of a Vitest project, its _project context_, is missing or cannot be used. The plugin writes one for each Vitest project to `node_modules/.cache/vitest-native/contexts/`, in the project's own `node_modules` or else the nearest one above it that holds React Native, as in a workspace with hoisted dependencies, and to `vitest-native-cache/contexts/` in the system temp directory when that cannot be written. Every test worker reads its configuration from that file. The message reads `the project context is invalid (<reason>)` when the file is missing, unreadable, from another vitest-native version, changed after it was written, or has a field missing, unknown or of the wrong shape, and names the field and the directory where they apply. A worker started without the plugin's configuration reports it too, and so does the plugin when it cannot find a context it wrote earlier in the run. It also fires when one Vitest project is handed another project's settings: give each Vitest project its own `root`. Otherwise re-run Vitest, and if it persists, delete the directory the message names.

## Loading your code

### `TRANSFORM_FAILED` {#TRANSFORM_FAILED}

Babel's worker could not compile a file at all: it failed to start, stopped answering (a very large file or out of memory; raise Node's `--max-old-space-size`), or ended early (for example a `process.exit()` in a Babel config, preset or plugin). It also fires for an asset with no name before its extension (`.png`), which Metro cannot register either, and for an asset loaded before the plugin finished configuring. A syntax error Babel reports in a file is a different error, with no code.

### `BABEL_IGNORES_FILE` {#BABEL_IGNORES_FILE}

A project file Node loads (through `require()` or `jest.requireActual`) is excluded by the project's Babel config `ignore` or `only`, so it cannot be compiled. babel-jest fails the same way. Remove it from `ignore`, or add it to `only`.

### `IMPORT_META_IN_NODE_OWNED` {#IMPORT_META_IN_NODE_OWNED}

A file Node loads compiled to CommonJS uses `import.meta` beyond `url`, `filename` and `dirname`, which CommonJS cannot provide. The message names the file and the property. If the file is in a package, let Vite load that package: add it to `transform: { exclude: [...] }`, and also to `test.server.deps.inline` when it is published as an ES module (`"type": "module"` or `.mjs`). If it is your own source, import it from the test instead of requiring it, or avoid the property in it.

### `UNDECLARED_DEPENDENCY_UNCOMPILED` {#UNDECLARED_DEPENDENCY_UNCOMPILED}

Node could not run a file of a package as published: it ships untranspiled source (JSX, Flow or TypeScript), or it is an ES module with a relative import that leaves out `.js` or `/index.js` (a re-export of `./Asset`, meaning `./Asset.js`), which only a bundler resolves. A missing package or a misspelled path is reported as Node reports it. That package is a dependency of an installed React Native package your project does not declare (or only a sibling declares). vitest-native compiles such a package, but not that package's dependencies, so the dependency was loaded as published. Nothing in the file ran. The message names the dependency and the package that pulled it in. Add the dependency to `transform: [...]`, or declare the parent package in your `package.json` dependencies, which compiles its dependencies too.

### `PRESET_UNAVAILABLE` {#PRESET_UNAVAILABLE}

A preset cannot be applied:

- it is listed in `presets`, but none of its packages resolve from the project root: set the Vitest project's `root` to the package that depends on them, or remove the preset;
- a preset module changed after the run started: restart the run;
- the installed package's exports could not be read;
- the Skia preset is on but Skia is not installed, or CanvasKit failed to load: install it, or set `presets: { skia: false }`;
- the reanimated preset needs a `react-native` component that is missing, usually because a `vi.mock('react-native')` replaces the whole module: spread `importOriginal()` into the mock instead.

The message says which.

### `PRESET_NOT_PREPARED` {#PRESET_NOT_PREPARED}

The Skia preset's mock was built before CanvasKit loaded. Inside a test run the setup file loads it first; a mock built outside a test run needs `await presets.skia().prepare()` first.

### `PRESET_REACT_MISMATCH` {#PRESET_REACT_MISMATCH}

Under the native engine, a preset builds its mock with the React that `react-native` uses, and the project or React Native Testing Library resolves a different copy of React. Hooks and contexts from one copy fail in a tree the other renders. The message names both paths. Install one copy of `react`: dedupe it in the workspace, or align the versions the packages ask for.

### `NITRO_HYBRID_OBJECT_UNAVAILABLE` {#NITRO_HYBRID_OBJECT_UNAVAILABLE}

A library asked Nitro for a native HybridObject, which has no implementation in tests. Use the library's own test mode if it has one, or mock the library with `vi.mock()`.

### `UNKNOWN_DISPATCH_STEP` {#UNKNOWN_DISPATCH_STEP}

vitest-native's module loader was given a step it does not know. Usually two copies of vitest-native, of different versions, are loaded into the same process; no configuration causes it otherwise. Install one vitest-native version (dedupe it in the workspace), and report it with your config if it persists.

### `SOURCE_EVALUATED_TWICE` {#SOURCE_EVALUATED_TWICE}

One file ran twice in the same worker: Vite loaded it for the test's imports, and Node loaded it through a `require()`. The two copies don't share state, so a store or cache written through one is not seen by the other. The message names the file, which side loaded it first, how the second load reached it, and the fix for that case. Files Node loaded through the same first `require()` share one cause: a `jest.mock` factory that requires a module importing 600 others is one cause, not 600 warnings. With [`ownership`](/guide/plugin-options#ownership) at its default, `'warn'`, the first file of each cause is printed in full, once per worker, and the end of the run lists each cause with its file count, its test files and the fix. Causes that start in one installed package by the same route are one line naming the package, and [`diagnostics: true`](/guide/plugin-options#diagnostics) lists every file of every cause with how Node reached it. With `'error'` it fails the test file. To accept a file that runs twice on purpose, list it in `ownership.allow: [{ path, reason }]`. An installed package's TypeScript source that a test both requires and imports runs twice unless [`experimental.nodeMocks`](/guide/plugin-options#experimental) is on: with it, Node loads the file once for both, and a `vi.mock` still reaches it.

### `PACKAGE_LOADED_TWICE` {#PACKAGE_LOADED_TWICE}

Under `engine: 'mock'`, one installed package ran twice in the same worker, as two different builds. Vite resolves a package by its `react-native` field, so it runs a package's source when that field names it (react-native-svg's `src/index.ts`). A library that Vitest leaves to Node requires or imports the same package by name, and Node follows `main` to the compiled build. The two copies don't share state, so the component a library gets from the package is not the one your test imports, and checks such as `instanceof` or a context lookup fail between them. Jest loads one copy. The message names the package, the file each side loaded, and the file that required it through Node (an `import` Node runs has no requiring file to name). Package metadata (`package.json`) and asset or stylesheet stubs are not counted. Not checked: a run on the `vmThreads` or `vmForks` pool, whose context does not use Node's module hooks, a split under `resolve.preserveSymlinks: true` (Vite's paths are then the links', not the files Node loads), a module a test imports that `vi.resetModules()` drops before the file ends, and a second build reached from a package that also hands Node an ES module of its own: Node's loader does not say which module imported it, and such a package's own files load the same way. To give the package one owner, alias its name to the build Node loads, so Node runs it for both: the message gives the alias, such as `resolve: { alias: [{ find: /^react-native-svg$/, replacement: 'react-native-svg/lib/commonjs/index.js' }] }`. With [`ownership`](/guide/plugin-options#ownership) at its default, `'warn'`, each package is reported once per worker; with `'error'` it fails the test file, and `ownership.allow` exempts a package's directory. Under `isolate: false`, test files share a worker, so with `'error'` only the first file that loads the package twice fails.

### `LIBRARY_REGISTRY_FAILED` {#LIBRARY_REGISTRY_FAILED}

vitest-native could not precompile the modules of libraries such as Reanimated and Worklets into one file, which makes them load faster. You see it as a warning, `could not precompile the library registry (…); those libraries load file by file, which is slower`, and results are unaffected; the code itself is raised only inside the process that builds the file. The build is retried once any file it read changes. To retry sooner, delete the `registry` folder in vitest-native's cache ([where it lives](/guide/troubleshooting#when-react-native-s-precompiled-modules-are-reused-or-rebuilt)). If the warning keeps coming back, report the reason it names.

### `PROJECT_BABEL_COMMONJS` {#PROJECT_BABEL_COMMONJS}

A project file compiled with your Babel config ([`projectBabel`](/guide/plugin-options#projectbabel)) came out as CommonJS, which Vite's module runner cannot run. vitest-native turns off the module transforms it knows, wherever a preset adds them, so a plugin or preset in your config transforms modules some other way. The message names the file and, when it is a plugin or preset vitest-native does not know, that entry. Leave it out of the config for tests, or set `projectBabel: 'never'`. The run does not fail when the plugin writing CommonJS is the only thing that sent the file to Babel: the file compiles with Oxc as before, without that plugin, and one warning names it. It fails when the file also needs another plugin or option from the config, because Oxc would drop what that does; the message lists them.

## Helpers and jest-compat

### `HELPERS_BEFORE_SETUP` {#HELPERS_BEFORE_SETUP}

A helper from `vitest-native/helpers` ran before the plugin's setup, and the message says the helpers were called before setup ran. Usually `reactNative()` is not in the Vitest config's `plugins` array, or the helper runs outside a test run.

### `WRONG_ENGINE_FOR_HELPER` {#WRONG_ENGINE_FOR_HELPER}

`setPlatform()` was called under the native engine, which picks platform files when the module graph loads. Set `reactNative({ platform: 'android' })`, or run each platform as its own Vitest project. See [helpers](/guide/helpers#setplatform-os).

### `JEST_API_UNSUPPORTED` {#JEST_API_UNSUPPORTED}

A `jest.*` API with no Vitest equivalent was called (such as `jest.createMockFromModule`), or a `jest.mock` factory was used that this test file never registered. For an unsupported API, the message names the replacement. See [jest-compat](/guide/jest-compat).

### `JEST_COMPAT_SETUP_MISSING` {#JEST_COMPAT_SETUP_MISSING}

A test file uses `jest.mock()` factories, but the jest-compat setup is not loaded. Add `jestCompatSetup` from `vitest-native/jest-compat` to `test.setupFiles`, ahead of any setup file that calls `jest.mock()`. See [jest-compat](/guide/jest-compat).

### `JEST_BINDING_NOT_FOLLOWED` {#JEST_BINDING_NOT_FOLLOWED}

`jestMockTransform()` met a `jest.mock`, `unmock`, `doMock` or `doUnmock` call through a further top-level name for the jest object, such as `const j = jest; j.mock(…)` or `const { mock } = jest; mock(…)`. It would not be hoisted or registered, so the test file fails instead of running without the mock. The message names the binding and both lines. Call the method on the jest object itself: the global `jest`, or `jest` imported from `@jest/globals` under any name. Jest does not hoist such a call either.

### `JEST_MOCK_VI_UNAVAILABLE` {#JEST_MOCK_VI_UNAVAILABLE}

`jestMockTransform()` rewrites `jest.mock()` and its siblings to calls on Vitest's `vi` object, which Vitest hoists only as `vi` or `vitest` imported from `vitest`. Where those calls run, the test file binds both names to something other than that import: its own variables, a namespace import (`import * as vitest`), or `vi` destructured from one, which is not yet initialised when Vitest moves `vi.mock` above it. Import `vi` from `vitest` by name, or rename the file's own `vi` or `vitest`.

### `JEST_MOCK_FACTORY_CYCLE` {#JEST_MOCK_FACTORY_CYCLE}

A `jest.mock` factory requires the module it mocks, directly or through something it loads. Use `jest.requireActual()` inside the factory for the real module, or break the cycle. It also fires when something requires the mocked module while its factory is still loading the real module, which `require()` cannot wait for: break the cycle, or import the module instead of requiring it.

### `JEST_MOCK_MISSING_EXPORT` {#JEST_MOCK_MISSING_EXPORT}

A module that Node loads called an export that a `jest.mock` it was given does not provide, so the module failed while it loaded. For example, `expo-constants` calls `requireOptionalNativeModule` from `expo-modules-core`, and a `jest.mock('expo-modules-core', () => ({ … }))` without it fails the load. The message names the module, the export, the mock and the file that registered it (for a `__mocks__` mock, its file), and keeps the original `… is not a function` error as its cause. A factory's object is the whole module, as under Jest, so the export is not filled in. Add the export to the mock, or build the mock on the real module: `jest.mock('x', () => ({ ...jest.requireActual('x'), … }))`.

### `REQUIRE_ACTUAL_ALIAS_UNSUPPORTED` {#REQUIRE_ACTUAL_ALIAS_UNSUPPORTED}

`jest.requireActual()` could not resolve a path that depends on a `resolve.alias` entry it cannot apply: a custom resolver, or a replacement that is not a string. String and RegExp aliases apply there as they do to imports. Rewrite that alias as one, or use a relative path.

### `JS_SPECIFIER_FOR_TS_SOURCE` {#JS_SPECIFIER_FOR_TS_SOURCE}

A file that Node loads, such as a workspace library's source, imports `./x.js` where only `./x.ts` exists. This is TypeScript's spelling under `"moduleResolution": "NodeNext"`. Node resolves only files that exist, and Jest and Metro don't resolve it either. Jest projects map the extension away with `moduleNameMapper: { '^(\\.{1,2}/.*)\\.js$': '$1' }`. Add the same rule as a `resolve.alias`, which applies to the files Node loads as it does to imports:

```ts
resolve: { alias: [{ find: /^(\.{1,2}\/.*)\.js$/, replacement: "$1" }] }
```

Or import the file without its extension.

### `MOCK_NOT_SEEN_BY_NODE` {#MOCK_NOT_SEEN_BY_NODE}

With [`experimental.nodeMocks`](/guide/plugin-options#experimental) on (or `ownershipModel: 'resolution'`, which turns it on), a `vi.mock` applies to modules Node loads too, as `jest.mock` does under Jest. This error means a module Node loads required the mocked module before the mock could be handed to it, so it fails by name instead of quietly loading the real module. The message names the mock as you wrote it (`jest.mock`, `vi.mock` or a `__mocks__` file), the file that required or imported it, and the reason.

With Vitest 5.1, when a test imports an installed package, the mocks that its declared dependencies (and theirs) can reach are built first: one with an `async` function as its factory, an automock or a `__mocks__` file. A synchronous factory runs when the module is required. So the reason is one of:

- a mock that could not be built first: the package does not declare the dependency, the factory returns a promise without being an `async` function, the same file also mocks the module with a synchronous factory, the mock's factory or `__mocks__` file imports something that was already loading, such as the package that is waiting for it, or the run uses Vitest 5.0;
- building the mock failed, with the error it failed with;
- a `vi.doMock` or `vi.doUnmock`, which Vitest applies only on the test's next import;
- a package that Vite and Node resolve to different files.

Import the mocked module in the test before the code that requires it, or give the mock a synchronous factory. If the test times out instead, look for a factory that awaits a promise made outside it, such as a helper's cached `import()` of the package that is waiting for the mock. The message is also printed once as a warning, because a package that probes for an optional dependency with `try { require(x) } catch {}` would otherwise swallow it.

## Hot runtime

These come from the opt-in [hot runtime](/guide/hot-runtime). Setting `hotRuntime: false` avoids all of them.

### `HOT_RUNTIME_OVERRIDDEN` {#HOT_RUNTIME_OVERRIDDEN}

`hotRuntime: true` (or an options object without `mode: 'auto'`) was set, but something in the config or on the command line rules it out: an explicit pool, `test.isolate`, `--no-isolate`, `--maxWorkers=1` and the like. Remove that setting, or use `hotRuntime: 'auto'` (or add `mode: 'auto'`) to fall back to per-file isolation instead of failing.

### `HOT_RUNTIME_UNAVAILABLE` {#HOT_RUNTIME_UNAVAILABLE}

The hot runtime's worker would load a different Vitest from the one running the tests, which would report no results rather than fail. It happens when vitest-native and Vitest resolve from different `node_modules` trees (linked packages, hoisted monorepo installs, mixed Vitest versions). Install one Vitest version reachable from vitest-native, or set `hotRuntime: false`.

### `HOT_MEMORY_UNBOUNDED` {#HOT_MEMORY_UNBOUNDED}

The hot runtime cannot enforce its memory budget with one worker, because Vitest then runs every file as one task. Use `maxWorkers` of 2 or more, set `hotRuntime: false`, or accept the risk with `hotRuntime: { allowUnboundedMemory: true }`. See [workers and memory](/guide/hot-runtime#workers-and-memory).

### `HOT_MEMORY_BUDGET_EXCEEDED` {#HOT_MEMORY_BUDGET_EXCEEDED}

The test process reached the hard memory limit the hot runtime derived from the host or container, so it stopped before the system could kill it. Reduce `maxWorkers`, give the run more memory, or set `hotRuntime: false`. `hotRuntime: { allowUnboundedMemory: true }` turns the limit off; use it only when something outside the run already bounds its memory.

### `HOT_RESIDENT_UNUSABLE` {#HOT_RESIDENT_UNUSABLE}

An earlier file on a reused worker left state open, usually an `act()` scope that never closed, and it did not close in time, so this file could not render. The message names the file that left it and the cause: when nothing in that file failed, an `act()` call it did not await (await it); otherwise often a test or hook that timed out inside `act()`. See [a test passes on its own but fails with other files](/guide/troubleshooting#a-test-passes-on-its-own-but-fails-when-run-with-other-files).

### `HOT_FILE_NOT_RUN` {#HOT_FILE_NOT_RUN}

A test file scheduled on a hot worker never ran, because an earlier step of the same task failed outside any test file. The message names the files and the cause; fix that cause first.

### `HOT_STATE_CAPTURE_FAILED` {#HOT_STATE_CAPTURE_FAILED}

The hot runtime could not record a piece of process state it restores between files. The message names it and the underlying error. Set `hotRuntime: false` and report it.

### `HOT_STATE_RESTORE_FAILED` {#HOT_STATE_RESTORE_FAILED}

After a file, some process state could not be restored to how it was before the file ran (for example `jest.mock` registrations that remain). The message says what was left. One cause a test can create: a global defined as non-configurable (`could not delete …`); define it with `configurable: true`. Set `hotRuntime: false` for the suite and report it with the file involved.

### `HOT_CJS_CACHE_RESET` {#HOT_CJS_CACHE_RESET}

Node's CommonJS module cache could not be reset safely between files, usually because a custom loader changed it. Set `hotRuntime: false`.

### `HOT_WORKER_ENV` {#HOT_WORKER_ENV}

The hot runtime's worker entry was started outside a `worker_threads` worker. This means another pool or tool started it; it is not a setting to change. Report it with your config.

### `HOT_WORKER_PRELOAD` {#HOT_WORKER_PRELOAD}

A hot worker could not load React Native from the project when it started. The message carries the underlying error, which is usually the same one a run with `hotRuntime: false` shows.

## CLI

### `COMPARE_REPORT_INVALID` {#COMPARE_REPORT_INVALID}

`vitest-native compare` read a JSON file that is not a Jest or Vitest report: it has no `testResults` array. compare prints the message and exits with code 2. The usual cause is a `--jest-results` path that names some other JSON file. Point it at the file Jest wrote with `--json --outputFile`, or leave out `--jest-results` and compare runs Jest itself.

## Ownership model (experimental)

These come only from [`experimental.ownershipModel`](/guide/plugin-options#experimental), which makes Vite and Node resolve each package to the same file. Turning the option off makes them go away. Most of them mean a vitest-native bug: report it with the Vitest config. The design is described in [ownership-model.md](https://github.com/danfry1/vitest-native/blob/main/packages/vitest-native/docs/ownership-model.md).

### `RESOLVER_INPUTS_MISSING` {#RESOLVER_INPUTS_MISSING}

A test worker runs with the option on, but the project's configuration has no resolver inputs, so Node would resolve as if the option were off while Vite resolves with it. The plugin records them before any worker starts, so this means a worker started without the plugin's setup step. Report it, with the Vitest config.

### `RESOLVER_INPUT_MISMATCH` {#RESOLVER_INPUT_MISMATCH}

Two parts of the run would resolve with different inputs, for example different `--conditions`, and a package could then load twice. The message names the setting and both values. Set `--conditions` in one place (`test.execArgv`, or `NODE_OPTIONS` for the whole run). If the values come from nothing you set, report it.

### `RESOLVER_ERROR` {#RESOLVER_ERROR}

The shared resolver failed while React Native's precompiled modules were being built. The message lists each failure. Report it, with the Vitest config and the packages it names.

### `BRIDGE_UNAVAILABLE` {#BRIDGE_UNAVAILABLE}

With `ownershipModel: 'resolution'`, Node's `require()` of a file Vite loads goes through a bridge to Vitest's main process. The bridge could not start: the main process could not listen, or the worker was not given the bridge's address. Report it, with the Vitest config.

### `BRIDGE_CONTRACT_CHANGED` {#BRIDGE_CONTRACT_CHANGED}

A part of Vitest or Vite the bridge relies on is not where this vitest-native version expects it, usually after a Vitest or Vite upgrade. Set the option back to `'resolver'`, and report it with the Vitest and Vite versions.

### `BRIDGE_FILE_REFUSED` {#BRIDGE_FILE_REFUSED}

A `require()` reached a file the bridge will not fetch: outside the project's directories, or refused by Vite's `server.fs` rules. Installed packages are always allowed. The message names the file. Move it inside the project, or allow its directory in `server.fs.allow`.

### `VITE_FETCH_FAILED` {#VITE_FETCH_FAILED}

Vite could not return its transform of a file a `require()` reached, or the bridge's thread ended before it did. The message carries Vite's own error; the bridge thread's error, if it has one, is printed separately as "the require bridge's thread:". Fix the error Vite reports; if there is none, report it.

### `VITE_FETCH_TIMEOUT` {#VITE_FETCH_TIMEOUT}

The main process did not return Vite's transform of a file a `require()` reached in time, so the `require()` cannot be answered and the bridge's thread was stopped. The usual cause is a transform that hangs, such as a Vite plugin waiting on something that never arrives. The message names the file.

### `REQUIRE_OF_ASYNC_VITE_MODULE` {#REQUIRE_OF_ASYNC_VITE_MODULE}

A `require()` reached a file with top-level `await`. `require()` cannot wait for it, and Node's own `require()` of such an ES module refuses it too. Import the file from the test, or a setup file, before the code that requires it runs.

### `REQUIRE_OF_EVALUATING_VITE_MODULE` {#REQUIRE_OF_EVALUATING_VITE_MODULE}

A `require()` reached a file Vite is part-way through evaluating, from outside that evaluation, while the evaluation waits on something else. Its exports are unfinished, so returning them would be wrong. Await the import that evaluates it before the code that requires it runs.

### `BRIDGED_EVALUATION_FAILED` {#BRIDGED_EVALUATION_FAILED}

A file Vite loads threw while it was being evaluated, so the `require()` of it fails too, as an import of it would. The original error is attached as the `cause`. Fix that error.

Next: [Troubleshooting](/guide/troubleshooting).
