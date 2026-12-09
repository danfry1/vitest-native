---
"vitest-native": minor
---

**Behaviour change: react-native-svg runs as itself under both engines, so its whole API is there and its components render the host components they render under Jest (`RNSVGSvgView`, `RNSVGGroup`, `RNSVGCircle`, …).** The `svg` preset that stood in for it lacked 62 of its 96 exports, among them `Filter` and the filter primitives, `Shape`, `SvgFromXml`, `SvgAst` and `parse`, and it rendered hosts named after each component (`Svg`, `Circle`). Update snapshots and queries that name those hosts, or keep the old preset with `reactNative({ presets: { svg: true } })`.
