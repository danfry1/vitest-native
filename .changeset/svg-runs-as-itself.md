---
"vitest-native": minor
---

**Behaviour change: react-native-svg runs as itself under the native engine.** Its whole API is there; the `svg` preset lacked 62 of its 96 exports, among them `Filter`, `Shape` and `parse`. Update tests written against the preset as below ([details](https://vitest-native.danfry.dev/guide/presets#react-native-svg)), or keep it with `reactNative({ presets: { svg: true } })`:

- Components render react-native-svg's hosts (`RNSVGSvgView`, `RNSVGCircle`, …), not `Svg` or `Circle`.
- Props arrive processed: `fill` is `{ type: 0, payload: … }`, so `toHaveProp('fill', 'red')` no longer matches; assert on the rendered tree.
- `SvgUri` and `SvgCssUri` now call `fetch(uri)` and log failures with `console.error`; mock `fetch` in those tests.

The mock engine keeps the preset (#1011).
