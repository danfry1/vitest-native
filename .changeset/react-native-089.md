---
"vitest-native": minor
---

**React Native 0.89 is supported, so the native engine no longer warns about it.** The range is now 0.86–0.89. The mock engine adds what 0.89 exports: `useAppState`, `useVerticalBarEdgeIOS`, `StatusBar.getVerticalBarEdgeIOS` and `AccessibilityInfo.isShowBordersEnabled`. It also gains `isHighTextContrastEnabled`, `isDarkerSystemColorsEnabled` and `isAccessibilityServiceEnabled`, which earlier releases have. No action needed.
