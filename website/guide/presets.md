# Third-Party Presets

Most React Native apps depend on native libraries — Reanimated, Gesture Handler, Navigation, and friends. Under Jest you wire up a manual mock or jest-setup for each. vitest-native ships **built-in presets** that stand in for these libraries, and they're **auto-detected** from your installed dependencies. A preset replaces the whole package it covers, its JavaScript API as well as its native code: an import of the package returns the preset's module, not the package's own entry, so behaviour the preset does not implement is absent from your tests.

The engine banner at the start of a run names the presets that run applies, and the project's own preset modules as the config names them:

```
[vitest-native] engine: native — real react-native@0.88.0 · mocked: gestureHandler, safeAreaContext, navigation, screens (platform ios, hot runtime)
```

## Auto-detection

If a supported library is installed, its preset applies automatically — you don't have to list it:

```ts
import { reactNative } from 'vitest-native'

export default defineConfig({
  plugins: [reactNative()], // presets for installed libs apply automatically
})
```

You can still list them explicitly if you want to be deliberate:

```ts
import { reactNative, presets } from 'vitest-native'

export default defineConfig({
  plugins: [
    reactNative({
      presets: [
        presets.reanimated(),
        presets.gestureHandler(),
        presets.safeAreaContext(),
        presets.navigation(),
      ],
    }),
  ],
})
```

Presets apply under **both** engines, with exceptions under the native engine. `expo`, `gestureHandler`, `flashList` and `svg` step aside: the Expo packages run as themselves against the engine's Expo runtime, gesture-handler and flash-list run as themselves with their own Jest setup, as a Jest suite lists it, and react-native-svg runs as written. Setting the preset to `true` (for example `presets: { expo: true }`) turns it back on. Setting `gestureHandler` or `flashList` to `false` leaves their own Jest setup running: it is the library's, not a preset, and their native layer cannot load without it. Several other presets serve their library's own test mock under the native engine; each row says which.

## Turning a preset off

An object keeps auto-detection and switches off the presets set to `false`; the package's real code then runs:

```ts
reactNative({ presets: { navigation: false } })
```

Under the native engine, Gesture Handler and FlashList already run as themselves, with the Jest setup each library ships. In the object form, `presets: { gestureHandler: false }` and `{ flashList: false }` keep that setup, so a setting carried over from older mocks changes nothing there and can be deleted. Under the mock engine they turn the preset off.

### Reanimated: its mock or the real library

Reanimated has two ways to run under Jest, and a suite is written against one of them:

| Your Jest setup | What it runs | Under vitest-native |
|---|---|---|
| `jest.mock('react-native-reanimated', () => require('react-native-reanimated/mock'))`, or no Reanimated setup | Reanimated's mock: animations land at once, and `getAnimatedStyle` finds no animated style | The default. The `reanimated` preset serves the same mock; delete the `jest.mock` line. |
| `setUpTests()` from `react-native-reanimated`, and no mock of it | The real library: mappers run, timed animations need timers advanced, and `getAnimatedStyle` reads the style the animated components set | `presets: { reanimated: false }` under the native engine, with Reanimated 4.7 or later declared in your `package.json`. The real library runs through its own Jest resolver; keep the setup file that calls `setUpTests()`. |

`vitest-native migrate` reads your Jest setup and writes the matching option. Reanimated's own matchers come with `setUpTests()` in the real-library mode, and vitest-native's with the preset. The mock engine has no real React Native for the library to run on, so keep the preset there.

## Available presets

| Preset | Library | What's mocked |
|--------|---------|---------------|
| `presets.reanimated()` | `react-native-reanimated` | Native engine with Reanimated 4.7+: Reanimated's own test mock (`react-native-reanimated/mock`), its whole API for the installed version, over the real package in its JS implementation, as a Jest suite gets it. Where that mock answers with a no-op, and only while it does, the preset runs Reanimated's own `interpolate`, `interpolateColor` and `clamp`, a `useAnimatedScrollHandler` / `useComposedEventHandler` that call their handlers (scroll, drag and momentum events of `Animated.ScrollView` and `Animated.FlatList`), and every hook that gives a shared value (`useSharedValue`, `useDerivedValue`, `useScrollOffset`, `useScrollViewOffset`, `useTimestamp`, `useAnimatedKeyboard`, `useAnimatedSensor`, and `makeMutable`) gives one with Reanimated 4's shape: `value`, `get`, `set`, `modify`, listeners (`addListener` / `removeListener`, which Gesture Handler 3 uses) and the mark `isSharedValue()` checks. Mock engine, or an older Reanimated: `useSharedValue`, `useAnimatedStyle`, `withTiming`, `withSpring`, `withDelay`, `withSequence`, `withRepeat`, layout animations (`FadeIn`, `FadeOut`, `SlideInRight`), `Easing`, Reanimated's own `interpolate`, `interpolateColor` and `clamp` (under the mock engine `interpolateColor` throws, and before Reanimated 4.5 so does `clamp`, while `interpolate` returns its first output value), `isSharedValue`, the same scroll hooks, `createAnimatedComponent` |
| `presets.worklets()` | `react-native-worklets` | Native engine: Worklets' own test mock (`lib/module/mock.js`), as a Jest suite installs it, so `runOnJS`, `runOnUI`, `scheduleOnRN` and `scheduleOnUI` behave as under Jest. Mock engine, or a Worklets without that mock: they run synchronously on the JS thread |
| `presets.gestureHandler()` | `react-native-gesture-handler` | Native engine: none needed, the real package runs with its own `jestSetup.js` mocking its native module and host components, as a Jest suite lists it (gesture-handler 3's hook API, the whole builder API). vitest-native also mocks the native button host that setup leaves real, so `Touchable`, `RectButton` and `BorderlessButton` can be pressed by `userEvent` and `fireEvent`. Gesture Handler 3's `Touchable` is not an accessibility element on iOS unless you pass `accessible`; set it once in your wrapper (for example `withUnistyles(Touchable)` with `accessible` defaulted) and `getByRole` finds it. Its Jest setup's mocks import React Native's `DrawerLayoutAndroid`, which can print React Native's deprecation for it. It is harmless; Jest's `require` does not print it ([why](/guide/troubleshooting#drawerlayoutandroid-is-deprecated), tracked in [#687](https://github.com/danfry1/vitest-native/issues/687)). Mock engine: `GestureHandlerRootView`, gesture handlers (Pan, Tap, LongPress, Pinch, Rotation, Fling), `Gesture` API (v2), `GestureDetector`, `Swipeable`, touchable wrappers, state constants |
| `presets.safeAreaContext()` | `react-native-safe-area-context` | Native engine: safe-area-context's own test mock (`jest/mock`), as a Jest suite installs it: zero insets on a 320x640 frame unless `<SafeAreaProvider initialMetrics>` gives metrics, with `useSafeAreaInsets`/`useSafeAreaFrame` as mock functions. Mock engine: `SafeAreaProvider`, `SafeAreaView`, `useSafeAreaInsets`, `useSafeAreaFrame`, `initialWindowMetrics`, `withSafeAreaInsets` |
| `presets.navigation()` | `@react-navigation/native`, `@react-navigation/native-stack`, `@react-navigation/bottom-tabs`, `@react-navigation/drawer`, `@react-navigation/elements` | `NavigationContainer`, `useNavigation`, `useRoute`, `useFocusEffect`, `useIsFocused`, `CommonActions`, `StackActions`, `TabActions`, `DrawerActions`, navigators |
| `presets.screens()` | `react-native-screens` | `enableScreens`, `Screen`, `ScreenContainer`, `ScreenStack` |
| `presets.asyncStorage()` | `@react-native-async-storage/async-storage` | in-memory store (`getItem`/`setItem`/`multiGet`/`mergeItem`/…) |
| `presets.expo()` | `expo-constants`, `expo-font`, `expo-asset`, `expo-splash-screen`, `expo-linking`, `expo-status-bar` | constants, fonts, assets, splash screen, linking, status bar |
| `presets.deviceInfo()` | `react-native-device-info` | string/bool/number getters with sync + async variants |
| `presets.mmkv()` | `react-native-mmkv` | in-memory `MMKV` + `useMMKV*` hooks, for mmkv 2 only: the library tests itself from v3 (its own in-memory backend under Vitest), so the preset steps aside |
| `presets.netInfo()` | `@react-native-community/netinfo` | Native engine: netinfo's own test mock (`jest/netinfo-mock.js`), as a Jest suite installs it: a connected cellular network. Mock engine: connected-wifi state, `fetch`/`refresh`/`addEventListener`/`useNetInfo`, state-type enums |
| `presets.svg()` | `react-native-svg` | Native engine: none needed, react-native-svg runs as itself and renders the host components it renders under Jest (`RNSVGSvgView`, `RNSVGGroup`, `RNSVGCircle`, …). Mock engine: `Svg`, `Path`, `Circle`, `Rect`, `G`, … as host components named after each component, and no filters, `Shape`, `SvgFromXml`, `SvgAst` or XML utilities |
| `presets.webview()` | `react-native-webview` | `WebView` (default + named) host component |
| `presets.vectorIcons()` | `@react-native-vector-icons/common` | `createIconSet` and the dynamic font loader shared by the v10+ scoped icon sets (not the legacy unscoped `react-native-vector-icons`) |
| `presets.flashList()` | `@shopify/flash-list` | Native engine: none needed, the real list runs with its own `jestSetup.js` measuring its layout, as a Jest suite lists it. Mock engine: `FlashList` rendering its data through `renderItem`, the ref surface, v2 recycler hooks |
| `presets.bottomSheet()` | `@gorhom/bottom-sheet` | Native engine: bottom-sheet's own test mock (`@gorhom/bottom-sheet/mock`), as a Jest suite installs it. Mock engine: `BottomSheet`, `BottomSheetModal` + provider, sheet views, scroll/list variants, `BottomSheetTextInput`, backdrop, footer |
| `presets.keyboardController()` | `react-native-keyboard-controller` | Native engine: keyboard-controller's own test mock (`react-native-keyboard-controller/jest`), as a Jest suite installs it. Mock engine: `KeyboardProvider`, `KeyboardAvoidingView`, `KeyboardAwareScrollView`, `KeyboardStickyView`, `KeyboardToolbar`, and the hooks at a closed keyboard, with shared values a test can write; the imperative `KeyboardController` is inert |
| `presets.unistyles()` | `react-native-unistyles`, `react-native-unistyles/reanimated` | Unistyles 3: `StyleSheet.configure`/`create` with themes, variants and compound variants, `useUnistyles`, `withUnistyles`, `UnistylesRuntime` theme switching, `mq` with `Display`/`Hide`; matches the library's own Jest mock and follows its source where that mock does less |
| `presets.skia()` | `react-native-skia`, `@shopify/react-native-skia` | Skia's own test mock (`Mock(CanvasKit)`) over CanvasKit, Skia compiled to WebAssembly: the `Skia` API computes with real Skia, `Canvas` and its drawing render as Views; plus Skia's Reanimated helpers (`usePathValue`, `useTexture`, …) and a `matchFont` that returns a font |

## react-native-svg

Under the native engine react-native-svg runs as itself, as under Jest. Tests written against the preset may need changes:

- Its components render the host components react-native-svg renders (`RNSVGSvgView`, or `RNSVGSvgViewAndroid` on Android, `RNSVGGroup`, `RNSVGCircle`, …), not hosts named `Svg` or `Circle`. Snapshots that contain an SVG change: check the diff, then run `vitest -u`.
- Props arrive processed. `fill="red"` becomes `{ type: 0, payload: 0xffff0000 }` (a signed number, `-65536`, on Android), so `toHaveProp('fill', 'red')` no longer matches; assert on the rendered tree instead.
- `SvgCss`, `SvgCssUri`, `SvgWithCss`, `SvgWithCssUri`, `LocalSvg`, `WithLocalSvg`, `inlineStyles` and `loadLocalRawResource` throw when used from `react-native-svg`, as they do in the app: react-native-svg moved them. Import them from `react-native-svg/css`.
- `SvgUri`, and `SvgCssUri` from `react-native-svg/css`, call `fetch(uri)` for any URI that is not a `data:` URI. Under the preset they did nothing. Mock `fetch` in those tests. They report a failure through the `console.error` in place when react-native-svg loaded, so a spy a test adds later does not see it; pass `onError` instead.
- `extendPresetMock('react-native-svg', …)` has no effect while the preset is off. Mock the package with `vi.mock` for your own code's imports. For a library's imports too, such as an icon set's, use `jest.mock` with [`jestMockTransform()`](/guide/jest-compat), or keep the preset. With `jestMockTransform()`, a root `__mocks__/react-native-svg` applies, as under Jest; the preset used to hide it.

To keep the preset, set `presets: { svg: true }`.

The mock engine keeps the preset.

## React Navigation

::: warning The navigation preset replaces React Navigation
Its `NavigationContainer` renders its children and nothing more: it never calls `onReady` and keeps no navigation state. A navigator renders every `Screen` it lists at once, and the `navigation` object's methods (`navigate`, `goBack`, `reset`, …) are `vi.fn()`s that do nothing. That suits a test that renders one screen and asserts on the calls it makes. It does not suit a test that renders the app's navigator and moves between screens, or app code that waits for `onReady` before it renders: navigating changes nothing, and the failure does not mention the preset. Turn it off to run the real React Navigation, which is plain JavaScript and runs under the native engine:

```ts
reactNative({ presets: { navigation: false } })
```

A native-stack navigator (`@react-navigation/native-stack`) also needs the screens preset off. Native-stack draws its header through react-native-screens, and with the screens preset on, header content such as `headerLeft` and `headerRight` does not render, so a query for a header button finds nothing:

```ts
reactNative({ presets: { navigation: false, screens: false } })
```
:::

The preset is detected from the `@react-navigation/*` packages in the table above. From Expo SDK 57, expo-router bundles its own React Navigation and installs none of them, so the preset never applies there and `navigation: false` changes nothing; the router's navigators already run for real. Before SDK 57, expo-router uses the installed `@react-navigation/*` packages, so its tests need `navigation: false` (see [Expo](/guide/expo)).

## Unistyles

Unistyles 3 resolves styles in native code, so its preset stands in for it. Its Babel plugin switches itself off under test (`NODE_ENV=test`), so nothing else needs configuring. The themes come from your app: load the module that calls `StyleSheet.configure` before any test renders, as the app does at startup:

```ts
// vitest.config.mts
test: { setupFiles: ['./src/unistyles.ts'] }
```

The preset agrees with Unistyles' own Jest mock (`react-native-unistyles/mocks`), which a migrating suite was written against, so that mock is no longer needed; remove it from `setupFiles` (`vitest-native migrate` does), because its `jest.mock()` calls would replace the preset. Where that mock does less than the library, the preset follows the device runtime's source:

- Styles resolve as the device parses them: breakpoint values (`{ xs: 10, md: 20 }`) and `mq` keys against the screen, `_web` styles dropped.
- Variants and compound variants apply by the device's rules, and `styles.useVariants()` selects them.
- `StyleSheet.configure()` validates its input and chooses the theme (`initialTheme`, `adaptiveThemes`, which follow the colour scheme) with the device's messages; `UnistylesRuntime.setTheme()`, `updateTheme()` and `setAdaptiveThemes()` take effect.
- `ScopedTheme` scopes a theme to its children (`name`, `invertedAdaptive`, `reset`), and `withUnistyles` applies its mappings and `uniProps`.
- `Display` and `Hide` follow `mq` against the screen size.
- vitest-native's `resetAllMocks()` returns the theme to what `StyleSheet.configure()` set.

What differs from a device:

- **Re-rendering.** A device restyles mounted views natively when the theme or the screen changes, without a React render. Here, components that use `useUnistyles()`, `withUnistyles`, `Display`, `Hide` or `ScopedTheme` re-render on a change; a component that only reads `StyleSheet.create` styles shows it on its next render.
- **Scoped themes on a later render.** `ScopedTheme` sets its theme while its children render, as on a device. A component inside it that later re-renders on its own, after a state change, reads `StyleSheet.create` styles against the app's theme, because only the native view keeps the scope on a device. `useUnistyles()` and `withUnistyles` keep the theme in scope when they mounted, so read scoped styles through them where a test re-renders.
- **Variants per component.** Unistyles' Babel plugin binds a `useVariants()` selection to each component, and the plugin is off under test, so the selection belongs to the stylesheet. A style read after another instance selected different variants (a `Pressable` style function, on press) sees that instance's selection.
- **No theme selected.** With several themes and none selected, a device throws on first use, while the preset falls back to the first theme, as Unistyles' Jest mock does.

## Skia

Skia is published as `react-native-skia` from 2.15.0 and as `@shopify/react-native-skia` up to 2.14.0; the preset shadows whichever the project has installed. It draws through a native binding that cannot load in Node, so its preset uses Skia's own test support. It loads CanvasKit (Skia compiled to WebAssembly, a dependency of Skia itself) and serves Skia's own test mock over it. The `Skia` API (paths, matrices, colours, pictures) therefore computes with real Skia, and `Canvas` and its drawing render as React Native Views. No configuration is needed, and Skia's `jestEnv`/`jestSetup` files are not used. Remove a hand-written mock of Skia, such as `vi.mock('@shopify/react-native-skia', () => require('@shopify/react-native-skia/lib/commonjs/mock').Mock(global.CanvasKit))`: the preset replaces it, and under the mock engine a `require()` of a path inside Skia's package returns the preset's module.

The named exports are read from the installed version, because Skia's API changes between releases (2.15.0 added `SkiaGraphiteView`; 3.0.5 removed `useVideo`), so an import resolves as it does in the app for whichever version the project has.

Beyond Skia's own mock, the preset adds Skia's Reanimated helpers (`usePathValue`, `useTexture`, `notifyChange`, …) running over the reanimated preset. Where the mock already defines one (`useClock`, `usePathInterpolation`, `useImageAsTexture` and the buffer hooks), the mock's placeholder is kept, as under Skia's Jest setup. It also makes `matchFont` and `useFont` return a font of the requested size, on Skia's default typeface, because CanvasKit has no system fonts and the mock's `useFont` ignores the size. As under Skia's Jest setup, `drawAsImage`, `drawAsPicture` and `drawAsImageFromPicture` are no-ops that return `undefined`; `Skia.PictureRecorder`, `Skia.Surface` and `makeImageSnapshot` draw for real.

The preset needs a worker pool (`threads`, the default, or `forks`): Skia's mock loads `react-native` through Node's `require`, which a VM pool does not route to the React Native mock, so a `vmThreads` or `vmForks` run is refused.

CanvasKit loads before each test file, as Skia's Jest environment does, so a project where Skia resolves, including a copy hoisted to a workspace root, pays that start-up cost in every file (about 20–30 ms in a fresh worker, more under parallel load). If CanvasKit cannot load, every test file fails with an error that names the cause. If no test touches Skia, turn the preset off with `reactNative({ presets: { skia: false } })`.

## Mock resets

Preset mocks keep working through `vi.resetAllMocks()` and `mockReset: true`. A reset clears the calls each spy recorded, but a builder still chains, so `LinearTransition.springify().damping(20)` returns the transition, and a `Gesture.Pan()` built at module scope keeps its `onStart(...)`. Every preset's mock functions are built with their implementation (`vi.fn(impl)`), which Vitest restores on a reset. A package test (`tests/preset-mock-reset.test.ts`) walks every preset and fails if a reset drops one.

## Supported library versions

The versions these libraries are supported at under the native engine. Each floor is the version Expo SDK 57 ships. CI runs each library at the version an Expo SDK 57 consumer project installs, and at the newest version in its range in the conformance check. A version outside its range may work, but nothing checks it.

| Library | Supported |
|---|---|
| `react-native-reanimated` | `>=4.5.0 <5` |
| `react-native-worklets` | `>=0.10.0 <1` |
| `react-native-gesture-handler` | `>=2.32.0 <4` |
| `react-native-svg` | `>=15.15.4 <16` |

## Migrating from manual mocks

If you're coming from Jest, you can usually **delete** your manual native-lib mocks — no more `jest.mock('react-native-reanimated', …)`, safe-area's `jest/mock`, or gesture-handler's jestSetup. Just have the package installed; the preset handles it. See [Migrating from Jest](/migration/from-jest#delete-third-party-native-lib-mocks).

## Your own presets

A library vitest-native has no preset for can get one of yours. Write it in a module whose default export is a preset, or a function returning one, and add the module's path to `presets`:

```ts
// test/presets/my-lib.ts
import { vi } from 'vitest'

export default () => ({
  name: 'myLib',
  modules: {
    'my-lib': {
      exports: ['useThing', 'ThingView'],
      factory: () => ({ useThing: vi.fn(() => 'thing'), ThingView: () => null }),
    },
  },
})
```

```ts
// vitest.config.mts: beside the auto-detected presets
reactNative({ presets: { './test/presets/my-lib.ts': true } })
// or in a full list, which replaces auto-detection
reactNative({ presets: [presets.reanimated(), './test/presets/my-lib.ts'] })
```

A preset is listed as a path, not as an object, because its factories run in the test workers, and a function in the config cannot reach them. The plugin imports the module once while it loads the config, to read its name and export names, and each worker imports it again. So that the config-time import works in Node:

- the module is an ES module (`export default`);
- `react-native` is a stand-in there, so the module may import it at its top level but should use it only inside its factories; anything else React Native needs (another React Native library, the app's code) is imported inside the factories;
- an export name is a name a variable could have; the default import is the whole object the factory returns;
- a factory that makes components, contexts or hooks uses the React it is given, `factory: ({ React }) => …`, rather than one the module imports: the module loads once per worker, and under the hot runtime's [`freshRuntime`](/guide/hot-runtime) each test file renders with its own React;
- async work goes in the preset's `prepare()`, which the workers await before any setup or test file loads.

A path resolves from the project root, the root each Vitest project gives Vite. A plugin shared by several projects with different roots therefore needs an absolute path, such as `fileURLToPath(new URL('./test/presets/my-lib.ts', import.meta.url))`. A package name resolves as `require()` resolves it from the root.

A preset object that is not exactly what one of vitest-native's factories returned is refused with this advice, including a built-in preset copied or extended with modules of its own. For one-off overrides of a preset that already exists, [`extendPresetMock`](/guide/helpers#extendpresetmock-pkg-overrides) is lighter.

## Transitive imports

Presets are redirected even when a library is reached *transitively* — for example Reanimated pulled in via Moti or keyboard-controller, or Gesture Handler via bottom-sheet. The redirect works through both the Vite graph and Node's loader hooks, so a library doesn't have to be a direct import to be shadowed.

Next: [Test Helpers](/guide/helpers).
