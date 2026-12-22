---
"vitest-native": minor
---

**Behaviour change: react-native-svg runs as itself under the native engine**, with the exports the `svg` preset lacked, such as `Filter` and `parse`. Update tests written against the preset ([details](https://vitest-native.danfry.dev/guide/presets#react-native-svg)), or keep it with `reactNative({ presets: { svg: true } })`:

- Snapshots with an SVG change (`RNSVGCircle`, not `Circle`), and props arrive processed. Check the diff, then run `vitest -u`.
- `SvgCss`, `SvgCssUri` and `LocalSvg` throw unless imported from `react-native-svg/css`, as in the app.
- `SvgUri` calls `fetch(uri)`, so mock `fetch`; `extendPresetMock('react-native-svg', …)` has no effect, so mock the package or keep the preset.

The mock engine keeps the preset (#1020).
