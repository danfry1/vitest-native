// Components
import { createViewMock } from "./components/View.js";
import { createTextMock } from "./components/Text.js";
import { createImageMock } from "./components/Image.js";
import { createTextInputMock } from "./components/TextInput.js";
import { createScrollViewMock } from "./components/ScrollView.js";
import { createFlatListMock } from "./components/FlatList.js";
import { createSectionListMock } from "./components/SectionList.js";
import { createModalMock } from "./components/Modal.js";
import { createPressableMock } from "./components/Pressable.js";
import { createTouchableOpacityMock } from "./components/TouchableOpacity.js";
import { createTouchableHighlightMock } from "./components/TouchableHighlight.js";
import { createTouchableWithoutFeedbackMock } from "./components/TouchableWithoutFeedback.js";
import { createTouchableNativeFeedbackMock } from "./components/TouchableNativeFeedback.js";
import { createActivityIndicatorMock } from "./components/ActivityIndicator.js";
import { createButtonMock } from "./components/Button.js";
import { createSwitchMock } from "./components/Switch.js";
import { createRefreshControlMock } from "./components/RefreshControl.js";
import { createStatusBarMock } from "./components/StatusBar.js";
import { createSafeAreaViewMock } from "./components/SafeAreaView.js";
import { createKeyboardAvoidingViewMock } from "./components/KeyboardAvoidingView.js";
import { createImageBackgroundMock } from "./components/ImageBackground.js";
import { createVirtualizedListMock } from "./components/VirtualizedList.js";
import { createInputAccessoryViewMock } from "./components/InputAccessoryView.js";
import { createDrawerLayoutAndroidMock } from "./components/DrawerLayoutAndroid.js";

// APIs
import { createPlatformMock } from "./apis/Platform.js";
import { createDimensionsMock } from "./apis/Dimensions.js";
import { createStyleSheetMock } from "./apis/StyleSheet.js";
import {
  createAnimatedMock,
  AnimatedValue,
  AnimatedValueXY,
  AnimatedColor,
} from "./apis/Animated.js";
import { createAlertMock } from "./apis/Alert.js";
import { createLinkingMock } from "./apis/Linking.js";
import { createAppStateMock } from "./apis/AppState.js";
import { createKeyboardMock } from "./apis/Keyboard.js";
import { createBackHandlerMock } from "./apis/BackHandler.js";
import { createVibrationMock } from "./apis/Vibration.js";
import { createPermissionsAndroidMock } from "./apis/PermissionsAndroid.js";
import { createAppearanceMock, resolveColorScheme } from "./apis/Appearance.js";
import { createPixelRatioMock } from "./apis/PixelRatio.js";
import { createLayoutAnimationMock } from "./apis/LayoutAnimation.js";
import { createClipboardMock } from "./apis/Clipboard.js";
import { createShareMock } from "./apis/Share.js";
import { createAccessibilityInfoMock } from "./apis/AccessibilityInfo.js";
import { createInteractionManagerMock } from "./apis/InteractionManager.js";
import { createAssetRegistryMock } from "./apis/AssetRegistry.js";
import { createPanResponderMock } from "./apis/PanResponder.js";
import { createToastAndroidMock } from "./apis/ToastAndroid.js";
import { createActionSheetIOSMock } from "./apis/ActionSheetIOS.js";
import { createLogBoxMock } from "./apis/LogBox.js";
import { createEasingMock } from "./apis/Easing.js";
import { createI18nManagerMock } from "./apis/I18nManager.js";
import { createDeviceEventEmitterMock } from "./apis/DeviceEventEmitter.js";
import { createUseAppStateMock } from "./apis/useAppState.js";
import { createUseVerticalBarEdgeIOSMock } from "./apis/useVerticalBarEdgeIOS.js";
import { createUseColorSchemeMock } from "./apis/useColorScheme.js";
import { createUseWindowDimensionsMock } from "./apis/useWindowDimensions.js";

// Native
import { createNativeModulesMock } from "./native/NativeModules.js";
import { createTurboModuleRegistryMock } from "./native/TurboModuleRegistry.js";
import { createUIManagerMock } from "./native/UIManager.js";
import {
  createEventEmitterMock,
  createNativeEventEmitterMock,
} from "./native/NativeEventEmitter.js";
import { createNativeComponentRegistryMock } from "./native/NativeComponentRegistry.js";
import { createRequireNativeComponentMock } from "./native/requireNativeComponent.js";

// Inline lightweight mocks (not worth separate files)
import { vi } from "vitest";
import React from "react";
import { hostComponent } from "./host.js";

function createAppRegistryMock() {
  return {
    registerComponent: vi.fn(),
    registerRunnable: vi.fn(),
    registerSection: vi.fn(),
    getAppKeys: vi.fn(() => []),
    unmountApplicationComponentAtRootTag: vi.fn(),
    runApplication: vi.fn(),
    setSurfaceProps: vi.fn(),
    registerHeadlessTask: vi.fn(),
    registerCancellableHeadlessTask: vi.fn(),
    startHeadlessTask: vi.fn(),
    cancelHeadlessTask: vi.fn(),
  };
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const sNorm = s / 100;
  const lNorm = l / 100;
  const c = (1 - Math.abs(2 * lNorm - 1)) * sNorm;
  const hPrime = h / 60;
  const x = c * (1 - Math.abs((hPrime % 2) - 1));
  let r1 = 0,
    g1 = 0,
    b1 = 0;
  if (hPrime < 1) {
    r1 = c;
    g1 = x;
  } else if (hPrime < 2) {
    r1 = x;
    g1 = c;
  } else if (hPrime < 3) {
    g1 = c;
    b1 = x;
  } else if (hPrime < 4) {
    g1 = x;
    b1 = c;
  } else if (hPrime < 5) {
    r1 = x;
    b1 = c;
  } else {
    r1 = c;
    b1 = x;
  }
  const m = lNorm - c / 2;
  return [Math.round((r1 + m) * 255), Math.round((g1 + m) * 255), Math.round((b1 + m) * 255)];
}

function createProcessColorMock() {
  // Basic named colors → ARGB integers (matches RN's processColor-test.js)
  const namedColors: Record<string, number> = {
    red: 0xffff0000,
    green: 0xff008000,
    blue: 0xff0000ff,
    white: 0xffffffff,
    black: 0xff000000,
    transparent: 0x00000000,
    yellow: 0xffffff00,
    cyan: 0xff00ffff,
    magenta: 0xffff00ff,
    orange: 0xffffa500,
    purple: 0xff800080,
    gray: 0xff808080,
    grey: 0xff808080,
  };

  return vi.fn((color: any): number | null | undefined => {
    if (color == null) return null;
    if (typeof color === "number") return color;
    if (typeof color === "string") {
      const lower = color.toLowerCase().trim();
      if (namedColors[lower] != null) return namedColors[lower];

      // #RRGGBB → 0xFFRRGGBB
      const hex6 = lower.match(/^#([0-9a-f]{6})$/);
      if (hex6) return (0xff000000 + parseInt(hex6[1], 16)) >>> 0;

      // #RGB → expand to #RRGGBB
      const hex3 = lower.match(/^#([0-9a-f]{3})$/);
      if (hex3) {
        const [r, g, b] = hex3[1].split("");
        return (0xff000000 + parseInt(`${r}${r}${g}${g}${b}${b}`, 16)) >>> 0;
      }

      // #RRGGBBAA → 0xAARRGGBB
      const hex8 = lower.match(/^#([0-9a-f]{8})$/);
      if (hex8) {
        const rgb = parseInt(hex8[1].slice(0, 6), 16);
        const alpha = parseInt(hex8[1].slice(6, 8), 16);
        return ((alpha << 24) + rgb) >>> 0;
      }

      // rgb(r, g, b) → 0xFFRRGGBB
      const rgbMatch = lower.match(/^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/);
      if (rgbMatch) {
        const [, r, g, b] = rgbMatch;
        return ((0xff << 24) + (parseInt(r) << 16) + (parseInt(g) << 8) + parseInt(b)) >>> 0;
      }

      // rgba(r, g, b, a) → 0xAARRGGBB
      const rgbaMatch = lower.match(/^rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([\d.]+)\s*\)$/);
      if (rgbaMatch) {
        const [, r, g, b, a] = rgbaMatch;
        const alpha = Math.round(parseFloat(a) * 255);
        return ((alpha << 24) + (parseInt(r) << 16) + (parseInt(g) << 8) + parseInt(b)) >>> 0;
      }

      // hsl(h, s%, l%) → 0xFFRRGGBB
      const hslMatch = lower.match(/^hsl\(\s*([\d.]+)\s*,\s*([\d.]+)%\s*,\s*([\d.]+)%\s*\)$/);
      if (hslMatch) {
        const [, h, s, l] = hslMatch;
        const [r, g, b] = hslToRgb(parseFloat(h), parseFloat(s), parseFloat(l));
        return ((0xff << 24) + (r << 16) + (g << 8) + b) >>> 0;
      }

      // hsla(h, s%, l%, a) → 0xAARRGGBB
      const hslaMatch = lower.match(
        /^hsla\(\s*([\d.]+)\s*,\s*([\d.]+)%\s*,\s*([\d.]+)%\s*,\s*([\d.]+)\s*\)$/,
      );
      if (hslaMatch) {
        const [, h, s, l, a] = hslaMatch;
        const [r, g, b] = hslToRgb(parseFloat(h), parseFloat(s), parseFloat(l));
        const alpha = Math.round(parseFloat(a) * 255);
        return ((alpha << 24) + (r << 16) + (g << 8) + b) >>> 0;
      }
    }
    // Real RN's processColor returns undefined for an unparseable color (the
    // native normalizer fails), rather than coercing to a default.
    return undefined;
  });
}

function createFindNodeHandleMock() {
  return vi.fn((_componentOrHandle: any) => null);
}

function createPlatformColorMock() {
  return vi.fn((..._names: string[]) => "PlatformColor");
}

function createDynamicColorIOSMock() {
  return vi.fn((_config: { dark: string; light: string }) => "DynamicColorIOS");
}

function createSettingsMock() {
  const settings: Record<string, any> = {};
  return {
    get: vi.fn((key: string) => settings[key]),
    set: vi.fn((obj: Record<string, any>) => Object.assign(settings, obj)),
    watchKeys: vi.fn(() => 0),
    clearWatch: vi.fn(),
  };
}

function createDeviceInfoMock() {
  return {
    getConstants: vi.fn(() => ({
      Dimensions: {
        window: { width: 390, height: 844, scale: 3, fontScale: 1 },
        screen: { width: 390, height: 844, scale: 3, fontScale: 1 },
      },
    })),
  };
}

function createVirtualizedSectionListMock() {
  const VirtualizedSectionList = React.forwardRef((props: any, ref: any) => {
    const { sections, renderItem, renderSectionHeader, keyExtractor, ...rest } = props;
    const children: any[] = [];
    if (sections) {
      sections.forEach((section: any, sectionIndex: number) => {
        if (renderSectionHeader) {
          children.push(
            React.createElement(
              React.Fragment,
              { key: `h-${sectionIndex}` },
              renderSectionHeader({ section }),
            ),
          );
        }
        if (section.data) {
          section.data.forEach((item: any, index: number) => {
            const key = keyExtractor ? keyExtractor(item, index) : `${sectionIndex}-${index}`;
            children.push(
              React.createElement(
                React.Fragment,
                { key },
                renderItem({ item, index, section, separators: {} }),
              ),
            );
          });
        }
      });
    }
    return React.createElement(
      hostComponent("VirtualizedSectionList"),
      { ...rest, ref },
      ...children,
    );
  });
  VirtualizedSectionList.displayName = "VirtualizedSectionList";
  return VirtualizedSectionList;
}

function createTouchableMock() {
  return {
    Mixin: {},
    TOUCH_TARGET_DEBUG: false,
    renderDebugView: vi.fn(() => null),
  };
}

// These are HOOKS: real RN memoizes the value with useRef, so it must survive
// re-renders. Previously each render minted a fresh value (losing animation
// state mid-test) — and rebuilt the entire Animated namespace to do it.
function createUseAnimatedValueMock() {
  return vi.fn((initialValue: number) => {
    const ref = React.useRef<InstanceType<typeof AnimatedValue> | null>(null);
    if (ref.current == null) ref.current = new AnimatedValue(initialValue);
    return ref.current;
  });
}

function createUseAnimatedValueXYMock() {
  return vi.fn((initialValue?: { x: number; y: number }) => {
    const ref = React.useRef<InstanceType<typeof AnimatedValueXY> | null>(null);
    if (ref.current == null) ref.current = new AnimatedValueXY(initialValue);
    return ref.current;
  });
}

function createUseAnimatedColorMock() {
  return vi.fn((initialValue?: any) => {
    const ref = React.useRef<InstanceType<typeof AnimatedColor> | null>(null);
    if (ref.current == null) ref.current = new AnimatedColor(initialValue);
    return ref.current;
  });
}

// Re-export all factories
export {
  // Components
  createViewMock,
  createTextMock,
  createImageMock,
  createTextInputMock,
  createScrollViewMock,
  createFlatListMock,
  createSectionListMock,
  createModalMock,
  createPressableMock,
  createTouchableOpacityMock,
  createTouchableHighlightMock,
  createTouchableWithoutFeedbackMock,
  createTouchableNativeFeedbackMock,
  createActivityIndicatorMock,
  createButtonMock,
  createSwitchMock,
  createRefreshControlMock,
  createStatusBarMock,
  createSafeAreaViewMock,
  createKeyboardAvoidingViewMock,
  createImageBackgroundMock,
  createVirtualizedListMock,
  createInputAccessoryViewMock,
  createDrawerLayoutAndroidMock,
  // APIs
  createPlatformMock,
  createDimensionsMock,
  createStyleSheetMock,
  createAnimatedMock,
  createAlertMock,
  createLinkingMock,
  createAppStateMock,
  createKeyboardMock,
  createBackHandlerMock,
  createVibrationMock,
  createPermissionsAndroidMock,
  createAppearanceMock,
  createPixelRatioMock,
  createLayoutAnimationMock,
  createClipboardMock,
  createShareMock,
  createAccessibilityInfoMock,
  createInteractionManagerMock,
  createAssetRegistryMock,
  createPanResponderMock,
  createToastAndroidMock,
  createActionSheetIOSMock,
  createLogBoxMock,
  createEasingMock,
  createI18nManagerMock,
  createDeviceEventEmitterMock,
  createUseColorSchemeMock,
  createUseWindowDimensionsMock,
  // Native
  createNativeModulesMock,
  createTurboModuleRegistryMock,
  createUIManagerMock,
  createEventEmitterMock,
  createNativeEventEmitterMock,
  createNativeComponentRegistryMock,
  createRequireNativeComponentMock,
};

/** Whether the installed React Native is `minor` (of 0.x) or later; unknown counts as newest. */
function isReactNative(minor: number, version?: string): boolean {
  const [, major, installed] = /^(\d+)\.(\d+)\./.exec(version ?? "") ?? [];
  return major !== "0" || Number(installed) >= minor;
}

export function buildReactNativeMock(
  platform: "ios" | "android" = "ios",
  reactNativeVersion?: string,
) {
  const events = createDeviceEventEmitterMock();
  const getOS = () => mock.Platform.OS;
  const ScrollView = createScrollViewMock(React);
  const RefreshControl = createRefreshControlMock(React);
  const VirtualizedList = createVirtualizedListMock(React, { ScrollView, RefreshControl, getOS });
  const mock: Record<string, any> = {
    // Components
    View: createViewMock(React),
    Text: createTextMock(),
    Image: createImageMock(() => mock),
    TextInput: createTextInputMock(React),
    ScrollView,
    FlatList: createFlatListMock(React, VirtualizedList),
    SectionList: createSectionListMock(React, VirtualizedList, getOS),
    Modal: createModalMock(),
    Pressable: createPressableMock(React),
    TouchableOpacity: createTouchableOpacityMock(React),
    TouchableHighlight: createTouchableHighlightMock(React),
    TouchableWithoutFeedback: createTouchableWithoutFeedbackMock(React),
    TouchableNativeFeedback: createTouchableNativeFeedbackMock(),
    ActivityIndicator: createActivityIndicatorMock(),
    Button: createButtonMock(),
    Switch: createSwitchMock(() => mock.Platform.OS, isReactNative(89, reactNativeVersion)),
    RefreshControl,
    StatusBar: createStatusBarMock(),
    SafeAreaView: createSafeAreaViewMock(),
    KeyboardAvoidingView: createKeyboardAvoidingViewMock(),
    ImageBackground: createImageBackgroundMock(),
    VirtualizedList,
    InputAccessoryView: createInputAccessoryViewMock(),
    DrawerLayoutAndroid: createDrawerLayoutAndroidMock(),

    // APIs
    Platform: createPlatformMock(platform),
    Dimensions: createDimensionsMock(),
    StyleSheet: createStyleSheetMock(() => mock.Dimensions.get("window").scale),
    Animated: createAnimatedMock(),
    Alert: createAlertMock(),
    Linking: createLinkingMock(events, getOS),
    AppState: createAppStateMock(events),
    Keyboard: createKeyboardMock(events),
    BackHandler: createBackHandlerMock(events, getOS),
    Vibration: createVibrationMock(),
    PermissionsAndroid: createPermissionsAndroidMock(getOS),
    Appearance: createAppearanceMock(),
    PixelRatio: undefined as any, // set below after Dimensions is available
    LayoutAnimation: createLayoutAnimationMock(),
    Clipboard: createClipboardMock(),
    Share: createShareMock(getOS),
    AccessibilityInfo: createAccessibilityInfoMock(events, getOS),
    InteractionManager: createInteractionManagerMock(),
    // Top-level export since RN 0.87 (weekly compat canary, issue #179).
    AssetRegistry: createAssetRegistryMock(),
    PanResponder: createPanResponderMock(),
    ToastAndroid: createToastAndroidMock(getOS),
    ActionSheetIOS: createActionSheetIOSMock(),
    LogBox: createLogBoxMock(),
    Easing: createEasingMock(),
    I18nManager: createI18nManagerMock(),
    DeviceEventEmitter: events,
    // Hooks React Native exports from 0.89.
    useAppState: createUseAppStateMock(() => mock.AppState),
    useVerticalBarEdgeIOS: createUseVerticalBarEdgeIOSMock(() => mock),
    useColorScheme: createUseColorSchemeMock(),
    useWindowDimensions: createUseWindowDimensionsMock(),

    // Native
    NativeModules: createNativeModulesMock(),
    TurboModuleRegistry: createTurboModuleRegistryMock(),
    UIManager: createUIManagerMock(),
    NativeEventEmitter: createNativeEventEmitterMock(events),
    // The same emitter under its older name, as in React Native.
    NativeAppEventEmitter: events,
    // Generic event emitter base class (top-level export since RN 0.86)
    EventEmitter: createEventEmitterMock(),
    NativeComponentRegistry: createNativeComponentRegistryMock(),
    requireNativeComponent: createRequireNativeComponentMock(),

    // Additional RN exports
    AppRegistry: createAppRegistryMock(),
    VirtualizedSectionList: createVirtualizedSectionListMock(),
    Touchable: createTouchableMock(),
    processColor: createProcessColorMock(),
    findNodeHandle: createFindNodeHandleMock(),
    PlatformColor: createPlatformColorMock(),
    DynamicColorIOS: createDynamicColorIOSMock(),
    Settings: createSettingsMock(),
    DeviceInfo: createDeviceInfoMock(),
    useAnimatedValue: createUseAnimatedValueMock(),
    useAnimatedValueXY: createUseAnimatedValueXYMock(),
    useAnimatedColor: createUseAnimatedColorMock(),
    RootTagContext: React.createContext(null as any),
    ReactNativeVersion: { major: 0, minor: 76, patch: 0 },
    Systrace: {
      beginEvent: vi.fn(),
      endEvent: vi.fn(),
      beginAsyncEvent: vi.fn(() => 0),
      endAsyncEvent: vi.fn(),
      counterEvent: vi.fn(),
      isEnabled: vi.fn(() => false),
    },
    DevSettings: {
      addMenuItem: vi.fn(),
      reload: vi.fn(),
    },
    Networking: {
      addListener: vi.fn(),
      removeListeners: vi.fn(),
    },
    unstable_batchedUpdates: vi.fn((fn: Function) => fn()),
    registerCallableModule: vi.fn(),
    codegenNativeCommands: vi.fn(() => ({})),
    codegenNativeComponent: vi.fn((name: string) => name),
    UTFSequence: { BOM: "\ufeff", BULLET: "\u2022", MIDDOT: "\u00b7", NBSP: "\u00a0" },

    // Deprecated but still exported (community packages)
    ProgressBarAndroid: (() => {
      const C = React.forwardRef((props: any, ref: any) =>
        React.createElement(hostComponent("ProgressBarAndroid"), { ...props, ref }),
      );
      C.displayName = "ProgressBarAndroid";
      return C;
    })(),
    PushNotificationIOS: {
      presentLocalNotification: vi.fn(),
      scheduleLocalNotification: vi.fn(),
      cancelAllLocalNotifications: vi.fn(),
      removeAllDeliveredNotifications: vi.fn(),
      getDeliveredNotifications: vi.fn(async () => []),
      addEventListener: vi.fn(() => ({ remove: vi.fn() })),
      requestPermissions: vi.fn(async () => ({ alert: true, badge: true, sound: true })),
      getInitialNotification: vi.fn(async () => null),
    },

    // Low-level / internal but importable
    NativeDialogManagerAndroid: {
      showAlert: vi.fn(),
    },
    usePressability: vi.fn(() => ({})),

    // Default export for CJS compat
    default: undefined as any,
  };

  // Wire PixelRatio to read from Dimensions dynamically
  mock.PixelRatio = createPixelRatioMock(() => mock.Dimensions.get("window"));

  // Wire Appearance.setColorScheme → useColorScheme so dark mode propagates
  const origSetColorScheme = mock.Appearance.setColorScheme;
  mock.Appearance.setColorScheme = vi.fn((scheme: string) => {
    origSetColorScheme(scheme);
    mock.useColorScheme._setScheme(resolveColorScheme(scheme));
  });

  // Wire Dimensions.set → useWindowDimensions so responsive layouts propagate
  const origDimensionsSet = mock.Dimensions.set;
  mock.Dimensions.set = vi.fn((dims: any) => {
    origDimensionsSet(dims);
    if (dims.window || dims.windowPhysicalPixels) {
      mock.useWindowDimensions._setDimensions(mock.Dimensions.get("window"));
    }
  });

  // What the device reports, as React Native hears it.
  events._observe("appearanceChanged", ({ colorScheme }) => {
    origSetColorScheme(colorScheme);
    mock.useColorScheme._setScheme(resolveColorScheme(colorScheme));
  });
  events._observe("didUpdateDimensions", (update) => mock.Dimensions.set(update));

  // Set default to self for `import RN from 'react-native'` compat
  mock.default = mock;

  return mock;
}
