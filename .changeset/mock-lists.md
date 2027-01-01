---
"vitest-native": minor
---

**Behaviour change: under the mock engine, `ScrollView` and the list components now work as they do in React Native.**

- `onEndReached`, pull to refresh, `userEvent.scrollTo` and `scrollToLocation` work on a list, and its separators, columns, section renderers and styles are followed.
- More props React Native refuses now throw, such as `alignItems` in a `ScrollView`'s `style` or a `SectionList` without `sections`. Items re-render for a new `renderItem` or `extraData`.
- `contentContainerStyle` is on the content view, and `refreshControl` is a prop of the host.

Change a test that looks for a `FlatList` host element, which is now `RCTScrollView`, and record `ScrollView` and list snapshots again. Every item still renders.
