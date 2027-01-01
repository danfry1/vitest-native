<!--
  GENERATED FILE — do not edit by hand.
  Regenerate with `bun run fidelity:report`. Source: the behavioral cross-check
  corpus (packages/vitest-native/crosscheck/) and known-differences.json.
-->
# Fidelity report

The `mock` engine is a reimplementation of React Native, so it could in principle
drift from real RN. vitest-native guards against that with a **behavioral
cross-check**: a corpus of probes runs the *same* assertions under the mock engine
**and** under real React Native, and any divergence fails CI. This page is
generated from the corpus itself, so the numbers below are exactly what ships.

## Summary

- **185 / 185 probes** match between the mock engine and real React Native (this page was generated against React Native 0.89.1).
- CI runs the same corpus across **React Native 0.86–0.89** on every commit to main.
- Per-version results straight from the CI matrix: [Fidelity Matrix](/guide/fidelity-matrix).
- Reproduce it yourself: `bun run crosscheck`.

### What this number covers

A matching probe count says how many comparisons pass, not how much of the mock they
reach. The corpus reaches 24 of 30 mocked APIs and 24 of 24 mocked components. The rest are not compared against real React Native at all — they are not known to differ, they are simply unmeasured.

Not reached by any probe:

- APIs: Alert, AssetRegistry, Clipboard, LogBox, useAppState, useVerticalBarEdgeIOS
- Components: (none)

The `native` engine needs no cross-check — it *is* real React Native.

## Probes

Each probe renders or exercises a real behavior (queries, presses, text input,
lists, scrolling, modals, and core API values) and compares the observable result
across both engines.

| Probe | Result |
| --- | --- |
| `a11y-role` | ✅ match |
| `a11y-state-disabled` | ✅ match |
| `accessibility-info-events` | ✅ match |
| `accessibility-info-queries` | ✅ match |
| `accessibility-label-read` | ✅ match |
| `accessibility-value` | ✅ match |
| `action-sheet-arguments` | ✅ match |
| `activityindicator-renders` | ✅ match |
| `animated-image-renders` | ✅ match |
| `animated-interpolation-live-style` | ✅ match |
| `animated-lists` | ✅ match |
| `animated-nested-styles` | ✅ match |
| `animated-scrollview-renders` | ✅ match |
| `animated-setvalue-updates-rendered-style` | ✅ match |
| `animated-surface` | ✅ match |
| `animated-text-renders` | ✅ match |
| `animated-transform-live-style` | ✅ match |
| `animated-value-initial-style` | ✅ match |
| `animated-values-outside-style` | ✅ match |
| `animated-view-renders` | ✅ match |
| `app-state-events` | ✅ match |
| `app-state-unknown-event` | ✅ match |
| `asset-resolve-source` | ✅ match |
| `back-handler-on-ios` | ✅ match |
| `button-renders-title` | ✅ match |
| `button-userpress` | ✅ match |
| `color-scheme-hook-follows-the-device` | ✅ match |
| `color-scheme-unspecified` | ✅ match |
| `composite-text-match` | ✅ match |
| `controlled-textinput-rerender` | ✅ match |
| `device-event-emitter` | ✅ match |
| `device-event-listener-edges` | ✅ match |
| `dimensions-event-in-physical-pixels` | ✅ match |
| `dimensions-window` | ✅ match |
| `disabled-Button-android` | ✅ match |
| `disabled-Button-ios` | ✅ match |
| `disabled-Pressable-android` | ✅ match |
| `disabled-Pressable-ios` | ✅ match |
| `disabled-Pressable-nested-press` | ✅ match |
| `disabled-Switch-android` | ✅ match |
| `disabled-Switch-ios` | ✅ match |
| `disabled-Text-android` | ✅ match |
| `disabled-Text-ios` | ✅ match |
| `disabled-TouchableHighlight-android` | ✅ match |
| `disabled-TouchableHighlight-ios` | ✅ match |
| `disabled-TouchableHighlight-nested-press` | ✅ match |
| `disabled-TouchableNativeFeedback-android` | ✅ match |
| `disabled-TouchableNativeFeedback-ios` | ✅ match |
| `disabled-TouchableNativeFeedback-nested-press` | ✅ match |
| `disabled-TouchableOpacity-android` | ✅ match |
| `disabled-TouchableOpacity-ios` | ✅ match |
| `disabled-TouchableOpacity-nested-press` | ✅ match |
| `disabled-TouchableWithoutFeedback-android` | ✅ match |
| `disabled-TouchableWithoutFeedback-ios` | ✅ match |
| `disabled-TouchableWithoutFeedback-nested-press` | ✅ match |
| `disabled-View-android` | ✅ match |
| `disabled-View-ios` | ✅ match |
| `drawerlayoutandroid-on-ios` | ✅ match |
| `easing-curves` | ✅ match |
| `easing-parameterised` | ✅ match |
| `flatlist-columns` | ✅ match |
| `flatlist-extra-data` | ✅ match |
| `flatlist-renders-items` | ✅ match |
| `get-all-by-role-count` | ✅ match |
| `get-by-text-miss-throws` | ✅ match |
| `host-refs-and-props` | ✅ match |
| `hunt-fireevent-press` | ✅ match |
| `hunt-pressable-children-fn` | ✅ match |
| `hunt-pressable-disabled-a11ystate` | ✅ match |
| `hunt-pressable-press-in-out` | ✅ match |
| `hunt-pressable-style-fn` | ✅ match |
| `hunt-processcolor-edge` | ✅ match |
| `hunt-stylesheet-compose-nullish` | ✅ match |
| `hunt-stylesheet-flatten-direct-falsy` | ✅ match |
| `hunt-stylesheet-flatten-empty` | ✅ match |
| `hunt-textinput-maxlength` | ✅ match |
| `i18nmanager-isrtl` | ✅ match |
| `image-render` | ✅ match |
| `imagebackground-props` | ✅ match |
| `inputaccessoryview-renders` | ✅ match |
| `inputaccessoryview-width` | ✅ match |
| `keyboard-events` | ✅ match |
| `keyboardavoidingview-children` | ✅ match |
| `layout-animation-presets` | ✅ match |
| `linking-arguments` | ✅ match |
| `linking-url-event` | ✅ match |
| `list-end-reached-FlatList` | ✅ match |
| `list-end-reached-SectionList` | ✅ match |
| `list-end-reached-VirtualizedList` | ✅ match |
| `list-host-FlatList` | ✅ match |
| `list-host-SectionList` | ✅ match |
| `list-host-VirtualizedList` | ✅ match |
| `list-in-list-scroll-events` | ✅ match |
| `list-in-modal-in-list` | ✅ match |
| `list-initial-scroll-index` | ✅ match |
| `list-item-component-FlatList` | ✅ match |
| `list-item-component-SectionList` | ✅ match |
| `list-item-component-VirtualizedList` | ✅ match |
| `list-item-keys-FlatList` | ✅ match |
| `list-item-keys-SectionList` | ✅ match |
| `list-item-keys-VirtualizedList` | ✅ match |
| `list-part-styles-FlatList` | ✅ match |
| `list-part-styles-SectionList` | ✅ match |
| `list-part-styles-VirtualizedList` | ✅ match |
| `list-parts-FlatList` | ✅ match |
| `list-parts-SectionList` | ✅ match |
| `list-parts-VirtualizedList` | ✅ match |
| `list-prop-edges` | ✅ match |
| `list-refresh-FlatList` | ✅ match |
| `list-refresh-SectionList` | ✅ match |
| `list-refresh-VirtualizedList` | ✅ match |
| `list-scroll-out-of-range` | ✅ match |
| `list-scroll-targets` | ✅ match |
| `list-scroll-view-props` | ✅ match |
| `list-separators-highlight-FlatList` | ✅ match |
| `list-separators-highlight-SectionList` | ✅ match |
| `list-separators-highlight-VirtualizedList` | ✅ match |
| `listener-that-is-not-a-function` | ✅ match |
| `matcher-checked-switch` | ✅ match |
| `matcher-contains-element` | ✅ match |
| `matcher-disabled-enabled` | ✅ match |
| `matcher-display-value` | ✅ match |
| `matcher-have-prop` | ✅ match |
| `matcher-on-the-screen` | ✅ match |
| `matcher-style` | ✅ match |
| `matcher-text-content` | ✅ match |
| `modal-visible-children` | ✅ match |
| `native-event-emitter-shares-device-events` | ✅ match |
| `nested-text` | ✅ match |
| `not-on-screen-after-unmount` | ✅ match |
| `permissions-off-android` | ✅ match |
| `pixelratio` | ✅ match |
| `pixelratio-rounding` | ✅ match |
| `placeholder-query` | ✅ match |
| `platform-os` | ✅ match |
| `platform-select` | ✅ match |
| `platform-select-partial` | ✅ match |
| `platform-version-type` | ✅ match |
| `pressable-disabled-suppresses-press` | ✅ match |
| `pressable-fires-onpress` | ✅ match |
| `processcolor` | ✅ match |
| `query-all-by-text` | ✅ match |
| `query-by-hint-text` | ✅ match |
| `query-by-label-text` | ✅ match |
| `query-by-role` | ✅ match |
| `query-by-role-name` | ✅ match |
| `query-by-testid-miss` | ✅ match |
| `query-by-text-regex` | ✅ match |
| `reanimated-interpolate-color` | ✅ match |
| `refreshcontrol-host` | ✅ match |
| `remove-all-listeners-reaches-every-emitter` | ✅ match |
| `responder-props-Button` | ✅ match |
| `responder-props-Pressable` | ✅ match |
| `responder-props-TouchableHighlight` | ✅ match |
| `responder-props-TouchableNativeFeedback` | ✅ match |
| `responder-props-TouchableOpacity` | ✅ match |
| `responder-props-TouchableWithoutFeedback` | ✅ match |
| `safeareaview-renders` | ✅ match |
| `scrollview-content` | ✅ match |
| `scrollview-fireevent-scroll` | ✅ match |
| `sectionlist-render` | ✅ match |
| `sectionlist-sections` | ✅ match |
| `share-arguments` | ✅ match |
| `statusbar-entries` | ✅ match |
| `stylesheet-create-identity` | ✅ match |
| `stylesheet-flatten` | ✅ match |
| `stylesheet-flatten-falsy` | ✅ match |
| `stylesheet-helpers` | ✅ match |
| `switch-render` | ✅ match |
| `testid-query` | ✅ match |
| `text-numberoflines-prop` | ✅ match |
| `text-renders` | ✅ match |
| `textinput-displayvalue` | ✅ match |
| `textinput-focus-blur` | ✅ match |
| `textinput-onchangetext` | ✅ match |
| `textinput-usertype` | ✅ match |
| `toast-off-android` | ✅ match |
| `touchable-highlight-onpress` | ✅ match |
| `touchable-opacity-onpress` | ✅ match |
| `touchable-without-feedback-onpress` | ✅ match |
| `vibration-arguments` | ✅ match |
| `view-onlayout` | ✅ match |
| `virtualizedsectionlist-sections` | ✅ match |
| `window-dimensions-hook` | ✅ match |
| `within-scoping` | ✅ match |

## Not gated by the cross-check

Some behaviors are deliberately left out of the gated corpus above because they
vary by React Native version, test environment, or device — a single fixed value
can't be correct for all of them, so pinning one would make the cross-check lie.
They are documented here rather than hidden.

| Area | Behavior | Why it isn't gated |
| --- | --- | --- |
| Default device metrics (Dimensions / PixelRatio) | The default window/screen size, pixel ratio and font scale are a fixed test-host default. Both engines report the same default — the cross-check gates that — but it is not any specific physical device. | Device metrics aren't behavior, and the default won't match a real device. Tests that depend on exact metrics should set them explicitly (e.g. Dimensions.set) rather than rely on the default. |
| Text onPress accessibilityRole | A &lt;Text&gt; with an onPress handler is auto-assigned accessibilityRole "link" by some React Native versions and not others. | Version-variant across the supported RN range — a single mock value can't match every minor, so it isn't pinned by a probe. |
| Appearance color scheme | Appearance.getColorScheme() reflects the host environment rather than a fixed value. | Environment-dependent (CI vs local, OS settings), so it isn't a stable cross-engine invariant to gate. |
| AppState.currentState | The mock engine reports "active" (a foregrounded app). Real React Native running under Node reports undefined, because it reads the value from a native module that only exists on a device — as it also does under Jest with React Native's own preset. | Not a cross-engine invariant: the value exists only because a device exists, the same case as the default device metrics above. The mock's value is pinned by its own suite so it cannot drift unnoticed; tests that branch on foreground state should set it explicitly rather than rely on either default. |
| Animated.getValue() | The mock engine adds a getValue() convenience reader to animated nodes. Real React Native exposes only the internal __getValue(), so the same call throws under engine:native. Separately, this mock applies timing/spring/decay synchronously rather than routing them through AnimatedValue.animate(), which real React Native does — so a suite spying on animate() observes nothing under the mock engine and a call under the native one. | Kept for suites already using it, and it now warns once per process pointing at __getValue(), which works under both engines. Removing it is a breaking change and belongs in a major. Every other difference in the Animated surface has been closed: the mock now implements Animated.Node, Animated.Event, Animated.Interpolation, attachNativeEvent, Value.track/stopTracking/animate, hasListeners and toJSON, and stopAnimation/resetAnimation moved off the shared base class to Value and Color, where React Native has them. |
| Host component names and snapshots | The mock engine renders host elements under their JavaScript component name — View, Text, TextInput — while real React Native uses the native view name: RCTView, RCTText. Real React Native also attaches props the mock leaves unset (a Text host carries allowFontScaling, ellipsizeMode and a style array beginning with { overflow: "hidden" }). It renames ARIA props on the way to the host (aria-label becomes accessibilityLabel, aria-modal becomes accessibilityViewIsModal from 0.89), where the mock mostly leaves them as written. | React Native Testing Library detects host component names at runtime, so queries, matchers and fireEvent behave identically either way and the corpus above verifies that. SNAPSHOTS DO NOT TRANSFER: a snapshot prints the host names and props the engine renders, in Jest's format (see [Snapshots](/guide/matchers#snapshots)), so a snapshot recorded under one engine, or under Jest's preset, fails under the other. Record snapshots under the engine the suite runs on, and re-record when switching. |
| InteractionManager.runAfterInteractions timing | The mock runs the task synchronously, during the runAfterInteractions() call. Real React Native defers it, so it has not run when the call returns and has run a tick later. Both run it exactly once. | A test asserting on the result immediately after the call passes under the mock engine and fails under the native one. Awaiting a tick, or asserting through findBy* queries, works under both. Making the mock defer would match React Native and Jest but breaks suites written against the synchronous behaviour, so it is disclosed rather than changed. |
| Answers that come from a device | Where React Native asks the device and there is none, the mock answers as a working device would. Share.share() resolves to sharedAction, Linking.canOpenURL() to true, and on Android PermissionsAndroid grants every request; Clipboard returns the string last set. Under engine:native these are dismissedAction, false, undefined and an empty string, because no native module is there to answer. ToastAndroid's duration and gravity constants have Android's values on both platforms, where React Native has zeros on iOS. | Neither answer is a device's, so there is nothing to compare. Set the answer a test depends on, for example with vi.mocked(Linking.canOpenURL).mockResolvedValue(false). What both engines are checked on is the arguments these calls refuse. |
| Appearance.setColorScheme() and listeners | The mock updates useColorScheme and calls Appearance's change listeners as soon as setColorScheme() is called. Real React Native changes the value getColorScheme() returns, and tells hooks and listeners when the device then reports appearanceChanged, which never comes under Node. | On a device the report follows the call, so the mock shows the end result. To change the scheme under either engine, use setColorScheme from vitest-native/helpers, or send appearanceChanged through DeviceEventEmitter. |
| new NativeEventEmitter() without a native module | On iOS, React Native throws when NativeEventEmitter is given no module. The mock accepts it. | A library passes its own native module, which a suite may not have mocked. Throwing would stop the suite at import, before the test that cares could say so. |
| What lists render, and when | The mock renders every item of a FlatList, SectionList or VirtualizedList at once. React Native renders the first ten, or initialNumToRender, and adds more as layout events tell it what is on screen; with initialScrollIndex it starts from that item. So under the mock onEndReached does not wait for the last item to render, scrollToIndex needs neither getItemLayout nor onScrollToIndexFailed, and onViewableItemsChanged is never called. The mock also leaves out React Native's console warnings about how a list is used, such as one inside a plain ScrollView or items without keys. | Nothing is laid out in a test, so React Native's choice of items there is not a device's either. To assert on an item past the tenth under engine:native, pass a larger initialNumToRender. |
