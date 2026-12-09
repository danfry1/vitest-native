---
"vitest-native": minor
---

**Behaviour change: react-native-svg runs as itself under both engines.** Its whole API is there, and its components render the host components they render under Jest (`RNSVGSvgView`, `RNSVGGroup`, `RNSVGCircle`, …). The `svg` preset that stood in for it lacked 62 of its 96 exports, among them `Filter` and the filter primitives, `Shape`, `SvgFromXml`, `SvgAst` and `parse`, and it rendered hosts named after each component (`Svg`, `Circle`). A library that `require`s react-native-svg gets the same package as a test that imports it. Update snapshots and queries that name the old hosts, or keep the preset everywhere with `reactNative({ presets: { svg: true } })`.
