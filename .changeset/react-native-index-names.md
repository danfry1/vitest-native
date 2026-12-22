---
"vitest-native": patch
---

**Native engine: an ES module library can import every name React Native still provides.** `unstable_batchedUpdates`, and names React Native adds outside its main export list such as `Touchable`, were not offered to a library Node loads as an ES module. Importing one failed with `does not provide an export named '…'`, or gave `undefined` through the library's own `export *`. No action needed.
