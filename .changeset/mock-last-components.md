---
"vitest-native": minor
---

**Under the mock engine, every component now renders what it renders in React Native.**

- `Animated.FlatList` and `Animated.SectionList` render their items, and `Animated.ScrollView` has its ref methods and works with `userEvent.scrollTo`.
- An `ImageBackground`'s `testID` and other props are on its image. `StatusBar`, an empty `InputAccessoryView` and one on Android render nothing.
- `DrawerLayoutAndroid` renders its navigation view on Android, and its methods throw on iOS. `StatusBar.currentHeight` is `null` on iOS.

Change a test that finds a `StatusBar` or `RefreshControl` host element: the first has none, the second is `PullToRefreshView` or `AndroidSwipeRefreshLayout`. Record snapshots of these components again.
