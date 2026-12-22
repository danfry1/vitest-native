# An optional peer a workspace library loads is not compiled

- **Class:** transform/resolution
- **Source:** #975. A workspace library (TypeScript, read from source) lists `expo` as an optional peer (and a devDependency) and imports it; the app declares only the library. On 0.16.0 every test file failed at import: "SyntaxError: The requested module './EventEmitter' does not provide an export named 'EventEmitter'".
- **Fixed by:** #976 (a regression guard for #924; `buggyRef` a833f71)
- **Needs:** nothing beyond this repository's install

## The bug

The engine compiles the dependencies of the React Native packages a run reaches (the closure walk). Since #924 a peer edge never followed an optional peer, so museum-expo, reached only as museum-ui's optional peer, was detected and compiled but never walked: museum-modules-core, its dependency, loaded as published, and its extensionless import resolved to the native platform file, which does not provide the named export.

## Expected behaviour

An installed optional peer that the package loads is walked as a required one is, so museum-modules-core is compiled and the test passes. One the package never loads is not.
