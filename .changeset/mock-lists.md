---
"vitest-native": minor
---

**Under the mock engine, `FlatList`, `SectionList` and `VirtualizedList` now work as they do in React Native.**

- `onEndReached`, pull to refresh and `userEvent.scrollTo` work on a list.
- `numColumns`, `ListItemComponent`, `CellRendererComponent`, header styles, separator props, `SectionSeparatorComponent` and a section's own `renderItem` are followed.
- Props React Native refuses now throw, and items re-render for a new `renderItem` or `extraData`.

Change a test that looks for a `FlatList` host element, which is now `RCTScrollView`, and record list snapshots again. Every item still renders.
