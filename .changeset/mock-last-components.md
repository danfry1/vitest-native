---
"vitest-native": minor
---

**Behaviour change: under the mock engine, `ImageBackground`, `StatusBar`, `RefreshControl`, `InputAccessoryView`, `DrawerLayoutAndroid` and the `Animated` lists render what they render in React Native.**

- `Animated.FlatList` and `Animated.SectionList` render their items, and `Animated.ScrollView` scrolls with `userEvent.scrollTo`.
- An `ImageBackground`'s `testID` is on its image. `StatusBar` and an empty `InputAccessoryView` render nothing.
- `DrawerLayoutAndroid` methods throw on iOS. `StatusBar.currentHeight` is `null` there, and setters React Native 0.87 removed are gone.

Change a test that finds a `StatusBar` or `RefreshControl` host element: the first has none, the second has the platform's name. Record snapshots of these components again.
