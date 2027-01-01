# Test Helpers

vitest-native ships a small set of helpers for controlling device state inside a test — dimensions, color scheme, safe-area insets, and native modules. Import them from `vitest-native/helpers`.

```ts
import {
  setDimensions,
  setColorScheme,
  setInsets,
  mockNativeModule,
  resetAllMocks,
} from 'vitest-native/helpers'
```

All helpers work under both engines, with two exceptions: `setPlatform` and the Keyboard and AppState simulation methods are mock-engine-only (see below).

## `setPlatform(os)`

::: warning Mock engine only
Under the native engine, `setPlatform()` throws: the platform is baked in when the real React Native module graph loads (`Platform.ios`/`Platform.android` and every `.ios.ts`/`.android.ts` file have already been selected). Set it in config instead — `reactNative({ platform: 'android' })` — or run both platforms as separate Vitest projects.
:::

Switch the platform for a test (mock engine). Affects `Platform.OS` and platform-specific behavior.

```ts
setPlatform('android')
```

## `setDimensions(dimensions)`

Override the screen dimensions reported by `Dimensions` and `useWindowDimensions`.

```ts
setDimensions({ width: 768, height: 1024 })
```

## `setColorScheme(scheme)`

Switch the color scheme reported by `Appearance` and `useColorScheme`.

```ts
setColorScheme('dark')
```

## `setInsets(insets)`

Override the safe-area insets reported by the auto-detected `react-native-safe-area-context` preset. Under the mock engine they reach `useSafeAreaInsets`, the insets context and `initialWindowMetrics`. Under the native engine the preset is the library's own Jest mock, and `setInsets` reaches `useSafeAreaInsets` only; to give every consumer (`SafeAreaInsetsContext`, `withSafeAreaInsets`) the same insets there, render under `<SafeAreaProvider initialMetrics={...}>`, as the library's testing guide does. No-op when the preset isn't active; undone by `resetAllMocks()`.

```ts
setInsets({ top: 59, bottom: 34, left: 0, right: 0 })
```

## `mockNativeModule(name, impl)`

Provide a mock implementation for a native module. The module becomes present for `NativeModules[name]`, `TurboModuleRegistry.get(name)` and `TurboModuleRegistry.getEnforcing(name)`. Under the native engine, a module no app registers is otherwise absent from the first two lookups, as on a device — see [which native modules exist](/guide/how-it-works#which-native-modules-exist).

```ts
mockNativeModule('MyNativeModule', {
  getValue: () => Promise.resolve(42),
  doSomething: () => {},
})
```

## `extendPresetMock(pkg, overrides)`

Merge overrides into a preset's module mock (and its `default` export, when that is an object) — for example to give `expo-constants` a real `expoConfig`, or to add an export a library calls that the preset does not model. Returns `false` when no preset mock exists for the package. Undone by `resetAllMocks()`.

```ts
extendPresetMock('expo-constants', {
  expoConfig: { name: 'my-app', scheme: 'my-app' },
})
```

## `resetAllMocks()`

Reset plugin-controlled state and clear all spies. Under the mock engine that restores the configured platform and the mock's defaults (390×844, light mode). Under the native engine it restores the configured platform's initial dimensions and colour scheme. Both engines reset active preset stores and undo `mockNativeModule` and `extendPresetMock` calls. Call it in an `afterEach` to keep tests isolated:

```ts
import { afterEach } from 'vitest'
import { resetAllMocks } from 'vitest-native/helpers'

afterEach(() => resetAllMocks())
```

Under the mock engine this also resets the Keyboard and AppState state described below, and removes listeners added through `DeviceEventEmitter`, `Keyboard`, `AppState` and `BackHandler`. Other listeners stay, such as one a module adds through its own `NativeEventEmitter` at import.

## Events from the device

A native module reports to JavaScript through `DeviceEventEmitter`. Send the event there and everything that listens for it hears it, under both engines: your own `NativeEventEmitter`, and React Native's `Keyboard`, `AppState`, `Linking`, `Appearance` and `AccessibilityInfo`.

```tsx
import { DeviceEventEmitter } from 'react-native'
import { act } from '@testing-library/react-native'

await act(() => DeviceEventEmitter.emit('url', { url: 'myapp://orders/1' }))
await act(() => DeviceEventEmitter.emit('appStateDidChange', { app_state: 'background' }))
```

Wrap it in `act` when a mounted component updates in response.

## Keyboard & AppState helpers

::: warning Mock engine only
These methods exist on the mock engine's `Keyboard` and `AppState`. Under the native engine those are React Native's real modules, which have no `_show`, `_hide` or `_setState`.
:::

The Keyboard and AppState mocks include internal helpers for simulating state changes, useful for testing listeners:

```ts
import { Keyboard, AppState } from 'react-native'

// Simulate keyboard show/hide (fires keyboardDidShow / keyboardDidHide listeners)
;(Keyboard as any)._show(336) // height in pixels
;(Keyboard as any)._hide()

// Simulate app state change (fires 'change' listeners)
;(AppState as any)._setState('background')
```

These are reset automatically by `resetAllMocks()`.

Next: [jest-compat Layer](/guide/jest-compat) or the [API Coverage](/api/coverage) reference.
