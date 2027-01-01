/**
 * Differential cross-check corpus.
 *
 * The SAME probes run under both engines (`engine: 'mock'` and `engine: 'native'`,
 * the latter executing real React Native). Each probe returns a small, canonical,
 * JSON-serializable value capturing an *observable behavior* a real test would
 * assert — a query result, a fired-event count, a resolved style, an accessibility
 * prop. The orchestrator (`scripts/crosscheck.mjs`) runs this file once per engine
 * and fails if any probe's value differs.
 *
 * We compare behavior, not raw render trees: real RN and the pure-JS mock attach
 * different incidental host props/wrappers, but the things tests actually depend on
 * must match. A divergence here is exactly "the mock drifted from real RN."
 *
 * Run via `bun run crosscheck` (both engines + diff). This file is not part of the
 * normal `test` / `test:native` suites.
 */
import { afterAll, afterEach, expect, test, vi } from "vitest";
import * as React from "react";
import {
  AccessibilityInfo,
  ActionSheetIOS,
  ActivityIndicator,
  Animated,
  Appearance,
  AppState,
  BackHandler,
  Button,
  DeviceEventEmitter,
  Dimensions,
  Easing,
  DrawerLayoutAndroid,
  FlatList,
  I18nManager,
  Image,
  ImageBackground,
  InputAccessoryView,
  InteractionManager,
  Keyboard,
  KeyboardAvoidingView,
  LayoutAnimation,
  Linking,
  Modal,
  NativeEventEmitter,
  PanResponder,
  PermissionsAndroid,
  PixelRatio,
  Platform,
  Pressable,
  processColor,
  RefreshControl,
  SafeAreaView,
  ScrollView,
  SectionList,
  Share,
  StatusBar,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  ToastAndroid,
  TouchableHighlight,
  TouchableNativeFeedback,
  TouchableOpacity,
  TouchableWithoutFeedback,
  useColorScheme,
  useWindowDimensions,
  Vibration,
  View,
  VirtualizedList,
  VirtualizedSectionList,
} from "react-native";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  userEvent,
  within,
} from "@testing-library/react-native";
import { interpolateColor } from "react-native-reanimated";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
// @ts-expect-error - asset imports are provided by the Vite plugin.
import assetLogo from "../tests-native/fixtures/assets/logo.png";
// @ts-expect-error - asset imports are provided by the Vite plugin.
import assetBadge from "../tests-native/fixtures/assets/badge@2x.png";
// @ts-expect-error - asset imports are provided by the Vite plugin.
import assetFont from "../tests-native/fixtures/assets/Glyphs.ttf";

afterEach(cleanup);

const results: Record<string, unknown> = {};
function probe(name: string, run: () => unknown | Promise<unknown>) {
  test(name, async () => {
    results[name] = await run();
  });
}

// --- queries ---
probe("text-renders", async () => {
  await render(<Text>cross-check</Text>);
  return { found: !!screen.queryByText("cross-check") };
});

probe("testid-query", async () => {
  await render(<View testID="box" />);
  return { found: !!screen.queryByTestId("box") };
});

probe("nested-text", async () => {
  await render(
    <View>
      <Text>alpha</Text>
      <Text>beta</Text>
    </View>,
  );
  return { alpha: !!screen.queryByText("alpha"), beta: !!screen.queryByText("beta") };
});

probe("placeholder-query", async () => {
  await render(<TextInput placeholder="your name" />);
  return { found: !!screen.queryByPlaceholderText("your name") };
});

probe("button-renders-title", async () => {
  await render(<Button title="Submit" onPress={() => {}} />);
  return { found: !!screen.queryByText("Submit") };
});

// --- events ---
// Interactive press uses userEvent (the full press gesture), which exercises the
// real responder path under the native engine — the realistic way apps test taps.
// (NOTE: bare `fireEvent.press` diverges here — it fires the mock's direct onPress
//  but not real RN's responder-driven Pressable. A real finding; tracked separately.)
probe("pressable-fires-onpress", async () => {
  let calls = 0;
  const user = userEvent.setup();
  await render(
    <Pressable testID="p" onPress={() => (calls += 1)}>
      <Text>tap</Text>
    </Pressable>,
  );
  await user.press(screen.getByTestId("p"));
  return { calls };
});

probe("pressable-disabled-suppresses-press", async () => {
  let calls = 0;
  const user = userEvent.setup();
  await render(
    <Pressable testID="p" disabled onPress={() => (calls += 1)}>
      <Text>tap</Text>
    </Pressable>,
  );
  await user.press(screen.getByTestId("p"));
  return { calls };
});

// Touchables share the same userEvent.press responder requirement as Pressable.
probe("touchable-opacity-onpress", async () => {
  let calls = 0;
  const user = userEvent.setup();
  await render(
    <TouchableOpacity testID="t" onPress={() => (calls += 1)}>
      <Text>tap</Text>
    </TouchableOpacity>,
  );
  await user.press(screen.getByTestId("t"));
  return { calls };
});

probe("touchable-highlight-onpress", async () => {
  let calls = 0;
  const user = userEvent.setup();
  await render(
    <TouchableHighlight testID="t" onPress={() => (calls += 1)}>
      <Text>tap</Text>
    </TouchableHighlight>,
  );
  await user.press(screen.getByTestId("t"));
  return { calls };
});

probe("touchable-without-feedback-onpress", async () => {
  let calls = 0;
  const user = userEvent.setup();
  await render(
    <TouchableWithoutFeedback testID="t" onPress={() => (calls += 1)}>
      <View>
        <Text>tap</Text>
      </View>
    </TouchableWithoutFeedback>,
  );
  await user.press(screen.getByTestId("t"));
  return { calls };
});

probe("textinput-onchangetext", async () => {
  let value = "";
  await render(<TextInput testID="i" onChangeText={(t) => (value = t)} />);
  await fireEvent.changeText(screen.getByTestId("i"), "typed");
  return { value };
});

probe("textinput-usertype", async () => {
  let calls = 0;
  let value = "";
  const user = userEvent.setup();
  await render(
    <TextInput
      testID="i"
      onChangeText={(t) => {
        calls += 1;
        value = t;
      }}
    />,
  );
  await user.type(screen.getByTestId("i"), "hey");
  // Both calls (one onChangeText per keystroke — the native engine no longer
  // double-fires now that TextInput is mocked at the boundary like jest's preset)
  // and the final value must match.
  return { calls, value };
});

probe("textinput-displayvalue", async () => {
  await render(<TextInput value="preset" onChangeText={() => {}} />);
  return { found: !!screen.queryByDisplayValue("preset") };
});

probe("button-userpress", async () => {
  let calls = 0;
  const user = userEvent.setup();
  await render(<Button title="Go" onPress={() => (calls += 1)} />);
  await user.press(screen.getByText("Go"));
  return { calls };
});

// --- more components ---
probe("switch-render", async () => {
  await render(<Switch testID="sw" value onValueChange={() => {}} />);
  const el = screen.getByTestId("sw");
  return { role: el.props.accessibilityRole, value: el.props.value };
});

probe("flatlist-renders-items", async () => {
  await render(
    <FlatList
      data={["a", "b", "c"]}
      keyExtractor={(item) => item}
      renderItem={({ item }) => <Text>{`item-${item}`}</Text>}
    />,
  );
  return {
    a: !!screen.queryByText("item-a"),
    b: !!screen.queryByText("item-b"),
    c: !!screen.queryByText("item-c"),
  };
});

probe("scrollview-fireevent-scroll", async () => {
  let y = -1;
  await render(
    <ScrollView testID="sv" onScroll={(e) => (y = e.nativeEvent.contentOffset.y)}>
      <Text>content</Text>
    </ScrollView>,
  );
  await fireEvent.scroll(screen.getByTestId("sv"), {
    nativeEvent: { contentOffset: { x: 0, y: 120 } },
  });
  return { y };
});

probe("modal-visible-children", async () => {
  // Probed by queryability (not toBeVisible — Modal's toBeVisible semantics are
  // RN/RNTL-version-quirky). A freshly-rendered visible Modal exposes its children;
  // a hidden one does not. Both engines must agree.
  await render(
    <Modal visible>
      <Text testID="mb">modal-body</Text>
    </Modal>,
  );
  const whenVisible = !!screen.queryByTestId("mb");
  await cleanup();

  await render(
    <Modal visible={false}>
      <Text testID="mb">modal-body</Text>
    </Modal>,
  );
  return { whenVisible, whenHidden: !!screen.queryByTestId("mb") };
});

// --- Animated (observable rendering/behavior only) ---
// Animated value *internals* (__getValue(), interpolation math) are exercised by
// the conformance suite — tests/rn-conformance/rn-Animated.test.ts. Here we gate
// only what a real test observes: that Animated.* host components render and are
// queryable, and that an Animated.Value drives a flattened style the same way under
// both engines. Anything timer/RAF-driven (timing/spring over a duration) is left
// out — it's nondeterministic across engines and belongs in the conformance suite.
probe("animated-view-renders", async () => {
  await render(<Animated.View testID="av" />);
  return { found: !!screen.queryByTestId("av") };
});

probe("animated-text-renders", async () => {
  await render(<Animated.Text>animated-copy</Animated.Text>);
  return { found: !!screen.queryByText("animated-copy") };
});

probe("animated-image-renders", async () => {
  await render(<Animated.Image testID="ai" source={{ uri: "https://example.com/a.png" }} />);
  return { found: !!screen.queryByTestId("ai") };
});

probe("animated-scrollview-renders", async () => {
  await render(
    <Animated.ScrollView testID="asv">
      <Text>scroll-body</Text>
    </Animated.ScrollView>,
  );
  return { found: !!screen.queryByTestId("asv"), body: !!screen.queryByText("scroll-body") };
});

probe("animated-value-initial-style", async () => {
  // An Animated.Value at its initial value must resolve to that number in the
  // flattened style a test would assert against (toHaveStyle relies on this).
  const opacity = new Animated.Value(0.3);
  await render(<Animated.View testID="av" style={{ opacity }} />);
  return { hit: passes(() => expect(screen.getByTestId("av")).toHaveStyle({ opacity: 0.3 })) };
});

probe("animated-setvalue-updates-rendered-style", async () => {
  // The class the node-graph refactor fixed: a setValue() AFTER render must be
  // visible in the rendered style (real RN's animated components re-render).
  // The observed value is returned, so the engines are compared on exactly
  // what a test would read.
  const opacity = new Animated.Value(0.3);
  await render(<Animated.View testID="av-live" style={{ opacity }} />);
  await act(async () => opacity.setValue(0.8));
  const style = StyleSheet.flatten(screen.getByTestId("av-live").props.style) as {
    opacity?: number;
  };
  return {
    observed: style?.opacity,
    hit: passes(() => expect(screen.getByTestId("av-live")).toHaveStyle({ opacity: 0.8 })),
  };
});

probe("animated-interpolation-live-style", async () => {
  // Interpolations are live nodes: moving the source value after render must
  // recompute the derived style (previously the mock froze the value computed
  // at interpolate() call time).
  const progress = new Animated.Value(0);
  const opacity = progress.interpolate({ inputRange: [0, 1], outputRange: [0.25, 0.75] });
  await render(<Animated.View testID="av-interp" style={{ opacity }} />);
  await act(async () => progress.setValue(1));
  const style = StyleSheet.flatten(screen.getByTestId("av-interp").props.style) as {
    opacity?: number;
  };
  return {
    observed: style?.opacity,
    hit: passes(() => expect(screen.getByTestId("av-interp")).toHaveStyle({ opacity: 0.75 })),
  };
});

probe("animated-transform-live-style", async () => {
  // The same liveness through a transform array (translateX driven by a value).
  const x = new Animated.Value(0);
  await render(<Animated.View testID="av-tx" style={{ transform: [{ translateX: x }] }} />);
  await act(async () => x.setValue(42));
  const style = StyleSheet.flatten(screen.getByTestId("av-tx").props.style) as {
    transform?: Array<Record<string, unknown>>;
  };
  return { transform: style?.transform };
});

// --- accessibility props (what RNTL byRole / toBeDisabled depend on) ---
probe("a11y-role", async () => {
  await render(<Pressable testID="p" accessibilityRole="button" />);
  return { role: screen.getByTestId("p").props.accessibilityRole };
});

probe("a11y-state-disabled", async () => {
  await render(<View testID="v" accessibilityState={{ disabled: true }} />);
  return { state: screen.getByTestId("v").props.accessibilityState };
});

// --- assertion matchers (what every test actually asserts with) ---
// Capture the matcher VERDICT (pass/fail) under each engine and compare. A
// divergence means an assertion that passes under one engine fails under the other.
function passes(fn: () => void): boolean {
  try {
    fn();
    return true;
  } catch {
    return false;
  }
}

probe("matcher-disabled-enabled", async () => {
  await render(
    <View>
      <Pressable testID="off" disabled>
        <Text>x</Text>
      </Pressable>
      <Pressable testID="on">
        <Text>y</Text>
      </Pressable>
    </View>,
  );
  const off = screen.getByTestId("off");
  const on = screen.getByTestId("on");
  return {
    offDisabled: passes(() => expect(off).toBeDisabled()),
    offEnabled: passes(() => expect(off).toBeEnabled()),
    onDisabled: passes(() => expect(on).toBeDisabled()),
    onEnabled: passes(() => expect(on).toBeEnabled()),
  };
});

probe("matcher-checked-switch", async () => {
  await render(<Switch testID="s" value onValueChange={() => {}} />);
  const el = screen.getByTestId("s");
  return { checked: passes(() => expect(el).toBeChecked()) };
});

probe("matcher-text-content", async () => {
  await render(<Text testID="t">hello world</Text>);
  const el = screen.getByTestId("t");
  return {
    full: passes(() => expect(el).toHaveTextContent("hello world")),
    partial: passes(() => expect(el).toHaveTextContent("world")),
    miss: passes(() => expect(el).toHaveTextContent("nope")),
  };
});

probe("matcher-style", async () => {
  await render(<View testID="v" style={{ opacity: 0.5, marginTop: 8 }} />);
  const el = screen.getByTestId("v");
  return {
    hit: passes(() => expect(el).toHaveStyle({ opacity: 0.5 })),
    miss: passes(() => expect(el).toHaveStyle({ opacity: 1 })),
  };
});

probe("matcher-display-value", async () => {
  await render(<TextInput testID="i" value="preset" onChangeText={() => {}} />);
  const el = screen.getByTestId("i");
  return {
    hit: passes(() => expect(el).toHaveDisplayValue("preset")),
    miss: passes(() => expect(el).toHaveDisplayValue("other")),
  };
});

probe("matcher-on-the-screen", async () => {
  await render(<View testID="v" />);
  const el = screen.getByTestId("v");
  return { onScreen: passes(() => expect(el).toBeOnTheScreen()) };
});

// Every way a component can be told it is disabled, on both platforms: whether it reads as
// disabled, and whether a press still reaches onPress. Components differ in which props
// stop a press, so each combination is compared rather than a sample.
const around = (Touchable: any) => (props: any) => (
  <Touchable {...props}>
    <View />
  </Touchable>
);
const canBeDisabled: Record<string, any> = {
  Button: (props: any) => <Button title="Save" {...props} />,
  Pressable,
  Switch,
  Text,
  TouchableHighlight: around(TouchableHighlight),
  TouchableNativeFeedback: around(TouchableNativeFeedback),
  TouchableOpacity,
  TouchableWithoutFeedback: around(TouchableWithoutFeedback),
  View,
};
const disabledValues = [undefined, null, true, false];
for (const os of ["ios", "android"] as const) {
  for (const [name, Component] of Object.entries(canBeDisabled)) {
    probe(`disabled-${name}-${os}`, async () => {
      const original = Platform.OS;
      (Platform as any).OS = os;
      const seen: Record<string, unknown> = {};
      try {
        for (const disabled of disabledValues)
          for (const aria of disabledValues)
            for (const state of disabledValues) {
              const onPress = vi.fn();
              await render(
                <Component
                  testID="c"
                  onPress={onPress}
                  {...(disabled === undefined ? {} : { disabled })}
                  {...(aria === undefined ? {} : { "aria-disabled": aria })}
                  {...(state === undefined ? {} : { accessibilityState: { disabled: state } })}
                />,
              );
              const el = screen.getByTestId("c");
              await fireEvent.press(el);
              seen[`disabled ${disabled}, aria ${aria}, state ${state}`] = {
                disabled: passes(() => expect(el).toBeDisabled()),
                presses: onPress.mock.calls.length,
              };
              await cleanup();
            }
      } finally {
        (Platform as any).OS = original;
      }
      return seen;
    });
  }
}

// A component's own responder handlers win over the caller's, such as a PanResponder's.
for (const [name, Component] of Object.entries(canBeDisabled)) {
  if (name === "Switch" || name === "Text" || name === "View") continue;
  probe(`responder-props-${name}`, async () => {
    const seen: Record<string, unknown> = {};
    for (const disabled of [true, false])
      for (const prop of ["onStartShouldSetResponder", "onMoveShouldSetResponder"])
        for (const answer of [true, false]) {
          const onPress = vi.fn();
          await render(
            <Component
              testID="c"
              onPress={onPress}
              disabled={disabled}
              {...{ [prop]: () => answer }}
            />,
          );
          const el = screen.getByTestId("c");
          await fireEvent.press(el);
          const fired = onPress.mock.calls.length;
          await userEvent.press(el);
          seen[`disabled ${disabled}, ${prop} ${answer}`] = [fired, onPress.mock.calls.length];
          await cleanup();
        }
    for (const disabled of [true, false]) {
      const onPress = vi.fn();
      const pan = PanResponder.create({ onStartShouldSetPanResponder: () => true });
      await render(
        <Component testID="c" onPress={onPress} disabled={disabled} {...pan.panHandlers} />,
      );
      await fireEvent.press(screen.getByTestId("c"));
      seen[`disabled ${disabled}, panHandlers`] = onPress.mock.calls.length;
      await cleanup();
    }
    return seen;
  });
}

// A disabled pressable blocks its own events only: a pressable inside it still works, and
// what it refuses reaches an enabled one around it.
for (const [name, Outer] of Object.entries({
  Pressable,
  TouchableHighlight,
  TouchableNativeFeedback,
  TouchableOpacity,
  TouchableWithoutFeedback,
} as Record<string, any>)) {
  probe(`disabled-${name}-nested-press`, async () => {
    const seen: Record<string, unknown> = {};
    for (const props of [
      { disabled: true },
      { "aria-disabled": true },
      { accessibilityState: { disabled: true } },
    ]) {
      const calls: string[] = [];
      const log = (who: string) => ({
        onPress: () => calls.push(`${who} press`),
        onPressIn: () => calls.push(`${who} pressIn`),
        onLongPress: () => calls.push(`${who} longPress`),
      });
      await render(
        <Pressable {...log("around")}>
          <Outer testID="outer" {...log("outer")} {...props}>
            <View>
              <Text testID="label">Save</Text>
              <TextInput testID="input" />
              <Pressable testID="inner" {...log("inner")} />
            </View>
          </Outer>
        </Pressable>,
      );
      for (const target of ["outer", "label", "input", "inner"])
        for (const event of ["press", "longPress", "pressIn", "user"]) {
          calls.length = 0;
          const el = screen.getByTestId(target);
          await (event === "user" ? userEvent.press(el) : fireEvent(el, event as "press"));
          seen[`${JSON.stringify(props)} ${target} ${event}`] = [...calls];
        }
      await cleanup();
    }
    return seen;
  });
}

// --- accessibility queries (how tests find elements) ---
probe("query-by-role", async () => {
  await render(
    <Pressable testID="p" accessibilityRole="button">
      <Text>Save</Text>
    </Pressable>,
  );
  return { found: !!screen.queryByRole("button") };
});

probe("query-by-role-name", async () => {
  await render(<Pressable accessibilityRole="button" accessibilityLabel="Save" />);
  return {
    hit: !!screen.queryByRole("button", { name: "Save" }),
    miss: !!screen.queryByRole("button", { name: "Cancel" }),
  };
});

probe("query-by-label-text", async () => {
  await render(<View testID="v" accessibilityLabel="Close dialog" />);
  return {
    hit: !!screen.queryByLabelText("Close dialog"),
    miss: !!screen.queryByLabelText("Open dialog"),
  };
});

probe("query-all-by-text", async () => {
  await render(
    <View>
      <Text>row</Text>
      <Text>row</Text>
      <Text>row</Text>
    </View>,
  );
  return { count: screen.queryAllByText("row").length };
});

// --- more events ---
probe("textinput-focus-blur", async () => {
  let focus = 0;
  let blur = 0;
  await render(<TextInput testID="i" onFocus={() => (focus += 1)} onBlur={() => (blur += 1)} />);
  await fireEvent(screen.getByTestId("i"), "focus");
  await fireEvent(screen.getByTestId("i"), "blur");
  return { focus, blur };
});

probe("view-onlayout", async () => {
  let width = -1;
  await render(<View testID="v" onLayout={(e) => (width = e.nativeEvent.layout.width)} />);
  await fireEvent(screen.getByTestId("v"), "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: 320, height: 48 } },
  });
  return { width };
});

// --- more components ---
// (NOTE: Text-with-onPress accessibilityRole is intentionally NOT gated — it's
//  version-dependent. The mock sets role "link" (matches RN 0.84), but real RN
//  0.81–0.83 don't set it. A single mock value can't match every RN minor, so this
//  default is a poor cross-version invariant — surfaced by the RN-matrix cross-check.)
probe("image-render", async () => {
  await render(
    <Image testID="img" source={{ uri: "https://example.com/x.png" }} accessibilityLabel="pic" />,
  );
  return {
    found: !!screen.queryByTestId("img"),
    byLabel: !!screen.queryByLabelText("pic"),
  };
});

// Asset modules register with each engine's AssetRegistry (Metro's generated
// `registerAsset` call), and resolveAssetSource must resolve the id the same way:
// real React Native's AssetSourceResolver against the mock's reimplementation.
probe("asset-resolve-source", async () => {
  const resolve = (id: number) => Image.resolveAssetSource(id);
  return {
    types: [typeof assetLogo, typeof assetBadge, typeof assetFont],
    logo: resolve(assetLogo),
    badge: resolve(assetBadge),
    font: resolve(assetFont),
  };
});

probe("sectionlist-render", async () => {
  await render(
    <SectionList
      sections={[
        { title: "A", data: ["a1", "a2"] },
        { title: "B", data: ["b1"] },
      ]}
      keyExtractor={(item) => item}
      renderItem={({ item }) => <Text>{`cell-${item}`}</Text>}
      renderSectionHeader={({ section }) => <Text>{`hdr-${section.title}`}</Text>}
    />,
  );
  return {
    a1: !!screen.queryByText("cell-a1"),
    b1: !!screen.queryByText("cell-b1"),
    hdrA: !!screen.queryByText("hdr-A"),
  };
});

// --- stateful / controlled behavior ---
// (NOTE: Switch toggling has a fireEvent-path divergence not gated here — the mock
//  carries onValueChange directly on the host so `fireEvent(sw,'valueChange',v)`
//  fires it, whereas real RN routes value changes through the native 'change' event.
//  Same class as the Pressable fireEvent.press finding; tracked separately.)
probe("controlled-textinput-rerender", async () => {
  const { rerender } = await render(<TextInput testID="i" value="a" onChangeText={() => {}} />);
  const before = !!screen.queryByDisplayValue("a");
  await rerender(<TextInput testID="i" value="ab" onChangeText={() => {}} />);
  return { before, after: !!screen.queryByDisplayValue("ab") };
});

probe("query-by-hint-text", async () => {
  await render(<View testID="v" accessibilityHint="Double tap to open" />);
  return { found: !!screen.queryByHintText("Double tap to open") };
});

// --- pure APIs ---
probe("stylesheet-helpers", () => ({
  // RN 0.85 removed the deprecated absoluteFillObject alias. absoluteFill is
  // the stable API shared by every RN version in the supported matrix.
  absolute: StyleSheet.absoluteFill,
  hairline: StyleSheet.hairlineWidth,
  composed: StyleSheet.flatten(StyleSheet.compose({ color: "red" }, { fontSize: 12 })),
}));

probe("platform-select", () => ({
  value: Platform.select({ ios: "i", android: "a", default: "d" }),
}));

probe("dimensions-window", () => {
  const w = Dimensions.get("window");
  return { width: w.width, height: w.height, scale: w.scale, fontScale: w.fontScale };
});

probe("pixelratio", () => ({
  get: PixelRatio.get(),
  fontScale: PixelRatio.getFontScale(),
}));

probe("stylesheet-flatten", () => StyleSheet.flatten([{ margin: 1 }, { margin: 3, padding: 2 }]));
probe("platform-os", () => ({ os: Platform.OS }));
probe("stylesheet-create-identity", () => {
  const s = StyleSheet.create({ a: { flex: 1 } });
  return { a: s.a };
});

// --- more components ---
probe("activityindicator-renders", async () => {
  await render(<ActivityIndicator testID="spin" />);
  return { found: !!screen.queryByTestId("spin") };
});

probe("keyboardavoidingview-children", async () => {
  await render(
    <KeyboardAvoidingView testID="kav">
      <Text>kav-body</Text>
    </KeyboardAvoidingView>,
  );
  return { found: !!screen.queryByTestId("kav"), body: !!screen.queryByText("kav-body") };
});

// --- composite / nested text matching (a core RNTL behavior tests rely on) ---
probe("composite-text-match", async () => {
  // getByText must match across nested <Text> as one string ("Hello World").
  await render(
    <Text testID="t">
      Hello <Text>World</Text>
    </Text>,
  );
  return {
    composite: !!screen.queryByText("Hello World"),
    substring: !!screen.queryByText("Hello", { exact: false }),
    exactMiss: !!screen.queryByText("Hello"),
  };
});

probe("query-by-text-regex", async () => {
  await render(<Text>Order #4815162342</Text>);
  return { found: !!screen.queryByText(/Order #\d+/) };
});

// --- within() scoping (scoped queries inside a subtree) ---
probe("within-scoping", async () => {
  await render(
    <View>
      <View testID="header">
        <Text>Title</Text>
      </View>
      <View testID="footer">
        <Text>Title</Text>
      </View>
    </View>,
  );
  const header = within(screen.getByTestId("header"));
  return {
    scopedHit: !!header.queryByText("Title"),
    globalCount: screen.queryAllByText("Title").length,
  };
});

probe("get-all-by-role-count", async () => {
  await render(
    <View>
      <Pressable accessibilityRole="button">
        <Text>One</Text>
      </Pressable>
      <Pressable accessibilityRole="button">
        <Text>Two</Text>
      </Pressable>
    </View>,
  );
  return { count: screen.queryAllByRole("button").length };
});

// --- accessibility value (sliders / progress — toHaveAccessibilityValue) ---
probe("accessibility-value", async () => {
  await render(
    <View
      testID="slider"
      accessibilityRole="adjustable"
      accessibilityValue={{ min: 0, max: 100, now: 40 }}
    />,
  );
  const el = screen.getByTestId("slider");
  // Read fields individually — comparing the whole object is key-order-sensitive
  // under JSON.stringify (an authoring artifact, not a behavior difference).
  const v = el.props.accessibilityValue ?? {};
  return {
    min: v.min,
    max: v.max,
    now: v.now,
    matcher: passes(() => expect(el).toHaveAccessibilityValue({ now: 40 })),
  };
});

// --- toHaveProp (a generic matcher many suites use) ---
probe("matcher-have-prop", async () => {
  await render(<View testID="v" accessibilityLabel="hi" pointerEvents="none" />);
  const el = screen.getByTestId("v");
  return {
    label: passes(() => expect(el).toHaveProp("accessibilityLabel", "hi")),
    pointer: passes(() => expect(el).toHaveProp("pointerEvents", "none")),
    miss: passes(() => expect(el).toHaveProp("accessibilityLabel", "bye")),
  };
});

// --- more pure APIs (deterministic; device/OS-stable across both engines) ---
probe("i18nmanager-isrtl", () => ({ isRTL: I18nManager.isRTL }));

probe("processcolor", () => ({
  named: processColor("red"),
  hex: processColor("#00ff00"),
  rgba: processColor("rgba(0, 0, 0, 0.5)"),
}));

probe("pixelratio-rounding", () => ({
  round: PixelRatio.roundToNearestPixel(8.4),
  layoutSize: PixelRatio.getPixelSizeForLayoutSize(10),
}));

probe("platform-version-type", () => ({ type: typeof Platform.Version }));

probe("platform-select-partial", () => ({
  hit: Platform.select({ ios: "i", android: "a" }),
  noMatch: Platform.select({ android: "a" }) ?? "<<undefined>>",
}));

probe("stylesheet-flatten-falsy", () =>
  StyleSheet.flatten([null, undefined, false, { margin: 1 }, { margin: 4 }]),
);

// --- more queries / matchers (core behaviors every suite depends on) ---
probe("query-by-testid-miss", async () => {
  await render(<View testID="present" />);
  return {
    present: !!screen.queryByTestId("present"),
    missing: screen.queryByTestId("absent") === null,
  };
});

probe("get-by-text-miss-throws", async () => {
  await render(<Text>only</Text>);
  return {
    throwsOnMiss: !passes(() => screen.getByText("nope")),
    findsHit: passes(() => screen.getByText("only")),
  };
});

probe("matcher-contains-element", async () => {
  await render(
    <View testID="parent">
      <Text testID="child">hi</Text>
    </View>,
  );
  const parent = screen.getByTestId("parent");
  const child = screen.getByTestId("child");
  return { contains: passes(() => expect(parent).toContainElement(child)) };
});

probe("not-on-screen-after-unmount", async () => {
  const view = await render(<View testID="v" />);
  const before = passes(() => expect(screen.getByTestId("v")).toBeOnTheScreen());
  await view.unmount();
  return { before, afterGone: screen.queryByTestId("v") === null };
});

probe("accessibility-label-read", async () => {
  await render(<View testID="v" accessibilityLabel="Submit" accessible />);
  const el = screen.getByTestId("v");
  return { label: el.props.accessibilityLabel, accessible: el.props.accessible };
});

probe("text-numberoflines-prop", async () => {
  await render(
    <Text testID="t" numberOfLines={2}>
      clamped
    </Text>,
  );
  return { numberOfLines: screen.getByTestId("t").props.numberOfLines };
});

// --- BUG-HUNT TRANCHE: behaviors most likely to diverge (interactive paths,
// computed a11y, input constraints, color edge cases). Divergences here are
// either real mock bugs to fix or genuinely version-variant behavior to document.
probe("hunt-pressable-style-fn", async () => {
  await render(<Pressable testID="p" style={({ pressed }) => ({ opacity: pressed ? 0.5 : 1 })} />);
  return {
    restingOpacity: passes(() => expect(screen.getByTestId("p")).toHaveStyle({ opacity: 1 })),
  };
});

probe("hunt-pressable-children-fn", async () => {
  await render(
    <Pressable testID="p">{({ pressed }) => <Text>{pressed ? "down" : "up"}</Text>}</Pressable>,
  );
  return { resting: !!screen.queryByText("up") };
});

probe("hunt-pressable-disabled-a11ystate", async () => {
  await render(
    <Pressable testID="p" disabled accessibilityRole="button">
      <Text>x</Text>
    </Pressable>,
  );
  const st = screen.getByTestId("p").props.accessibilityState ?? {};
  return { disabled: st.disabled ?? "<<unset>>" };
});

probe("hunt-fireevent-press", async () => {
  let n = 0;
  await render(
    <Pressable testID="p" onPress={() => (n += 1)}>
      <Text>x</Text>
    </Pressable>,
  );
  await fireEvent.press(screen.getByTestId("p"));
  return { calls: n };
});

probe("hunt-pressable-press-in-out", async () => {
  let inN = 0;
  let outN = 0;
  await render(
    <Pressable testID="p" onPressIn={() => (inN += 1)} onPressOut={() => (outN += 1)}>
      <Text>x</Text>
    </Pressable>,
  );
  await fireEvent(screen.getByTestId("p"), "pressIn");
  await fireEvent(screen.getByTestId("p"), "pressOut");
  return { inN, outN };
});

probe("hunt-textinput-maxlength", async () => {
  const user = userEvent.setup();
  await render(<TextInput testID="i" maxLength={3} />);
  await user.type(screen.getByTestId("i"), "abcdef");
  return { clampedToAbc: passes(() => expect(screen.getByTestId("i")).toHaveDisplayValue("abc")) };
});

// Note: Switch `valueChange` routing, Text-onPress `accessibilityRole`, and
// Appearance.getColorScheme() were probed too but are intentionally NOT gated —
// the first two are version-variant (a single mock value can't match every RN
// minor) and the third is environment-dependent. See the version-variant notes
// elsewhere in this file.
// --- APIs the corpus did not reach ---
//
// Measured: only 9 of 27 mocked APIs were referenced by any probe, so the published
// "81/81 match" rested on a third of the API surface. These cover the ones where a
// difference would be a real mock bug rather than an unavoidable device difference:
// pure math, and state the mock owns end to end.

// Easing is pure math with no native side, so every value must agree exactly. The
// bezier implementation is the one most likely to drift.
probe("easing-curves", () => {
  const at = (fn: (t: number) => number) => [0, 0.25, 0.5, 0.75, 1].map((t) => +fn(t).toFixed(6));
  return {
    linear: at(Easing.linear),
    ease: at(Easing.ease),
    quad: at(Easing.quad),
    cubic: at(Easing.cubic),
    sin: at(Easing.sin),
    circle: at(Easing.circle),
    exp: at(Easing.exp),
    bezier: at(Easing.bezier(0.25, 0.1, 0.25, 1)),
    step0: at(Easing.step0),
    step1: at(Easing.step1),
    inCubic: at(Easing.in(Easing.cubic)),
    outCubic: at(Easing.out(Easing.cubic)),
    inOutCubic: at(Easing.inOut(Easing.cubic)),
    poly3: at(Easing.poly(3)),
  };
});

probe("easing-parameterised", () => ({
  elastic: [0.25, 0.5, 0.75].map((t) => +Easing.elastic(1)(t).toFixed(6)),
  back: [0.25, 0.5, 0.75].map((t) => +Easing.back(1.5)(t).toFixed(6)),
  bounce: [0.25, 0.5, 0.75].map((t) => +Easing.bounce(t).toFixed(6)),
}));

// The installed React Native version, read through the FILESYSTEM: both engines
// intercept react-native resolution (the mock's CJS bridge answers even
// createRequire), so a require-based read would report the wrong thing under
// exactly one of the two runs being compared. Probes gated on this are removed
// from BOTH sides symmetrically, so the comparator sees matching key sets.
const rnMinor = (() => {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (;;) {
    const manifest = path.join(dir, "node_modules", "react-native", "package.json");
    if (fs.existsSync(manifest)) {
      return Number(JSON.parse(fs.readFileSync(manifest, "utf8")).version.split(".")[1]);
    }
    const parent = path.dirname(dir);
    if (parent === dir) return 0;
    dir = parent;
  }
})();

// InteractionManager's contract is that the task runs and the handle is thenable.
// React Native 0.87 removed the API outright (the index traps access behind a DEV
// invariant), so from 0.87 the probe is gated off rather than deleted: the matrix
// legs on 0.81-0.86 still compare it, and a gated probe is absent from both sides.
if (rnMinor < 87)
  probe("interaction-manager", async () => {
    let ran = 0;
    const handle = InteractionManager.runAfterInteractions(() => {
      ran += 1;
    });
    // Deliberately NOT asserting on the value immediately after the call: the mock runs
    // the task eagerly and real React Native defers it a tick. That timing difference is
    // recorded in known-differences.json. What both must agree on is that the task does
    // run, once, and that the handle is thenable and cancellable.
    await new Promise((resolve) => setTimeout(resolve, 50));
    return {
      ranEventually: ran,
      thenable: typeof (handle as { then?: unknown })?.then === "function",
      cancellable: typeof (handle as { cancel?: unknown })?.cancel === "function",
    };
  });

// A pub/sub the mock owns entirely — no device involved, so it must round-trip alike.
probe("device-event-emitter", () => {
  const seen: unknown[] = [];
  const sub = DeviceEventEmitter.addListener("vn-crosscheck-event", (...args: unknown[]) =>
    seen.push(args),
  );
  DeviceEventEmitter.emit("vn-crosscheck-event", 1, "two");
  const afterEmit = JSON.stringify(seen);
  sub.remove();
  DeviceEventEmitter.emit("vn-crosscheck-event", 3);
  return { afterEmit, afterRemove: JSON.stringify(seen) };
});

// --- Animated API surface ---
//
// Every probe above pins a BEHAVIOUR. These pin the SHAPE, because a member the mock
// invents is a portability trap that no behavioural probe would catch: code written
// against it passes under the mock engine and throws under the native one. It runs
// both ways — a real React Native member the mock lacks is the same trap in reverse.
//
// The two allowlists are the divergences that exist today, enumerated so they are
// reviewed rather than invisible. Anything NEW on either side fails this probe.
// Members starting with "_" are excluded: React Native's own internals are prefixed
// that way, and so are the mock's deliberate test helpers (_reset, _setState, _show).
const KNOWN_MOCK_EXTRA = new Set([
  // The one remaining divergence, and it is deliberate. Real React Native exposes only
  // __getValue(); this convenience reader stays for suites already using it, but warns
  // once per process because the same call throws under engine:'native'. Removing it is
  // a breaking change and belongs in a major.
  "getValue",
]);
const KNOWN_MOCK_MISSING = new Set<string>([
  // Emptied: every member React Native had and the mock lacked is now implemented.
  // Anything added back here is a gap, and should carry a reason.
]);

function publicMembers(value: unknown): string[] {
  const found = new Set<string>();
  let cursor = value as object | null;
  while (cursor && cursor !== Object.prototype) {
    for (const key of Object.getOwnPropertyNames(cursor)) found.add(key);
    cursor = Object.getPrototypeOf(cursor);
  }
  return [...found]
    .filter((key) => key !== "constructor" && !key.startsWith("_"))
    .filter((key) => !KNOWN_MOCK_EXTRA.has(key) && !KNOWN_MOCK_MISSING.has(key))
    .sort();
}

// LayoutAnimation's preset shortcuts. `LayoutAnimation.easeInEaseOut()` is the
// idiomatic one-liner in a React Native codebase, and the mock did not have it at all —
// it threw "is not a function" while the same code worked under the native engine. A
// behavioural probe cannot catch a member that does not exist, so this checks it is
// callable and reports the shape the caller sees.
probe("layout-animation-presets", () => {
  const api = LayoutAnimation as unknown as Record<string, unknown>;
  const callable = (name: string) => {
    if (typeof api[name] !== "function") return "<<missing>>";
    try {
      (api[name] as () => void)();
      return "callable";
    } catch (error) {
      return `threw: ${(error as Error).message.slice(0, 40)}`;
    }
  };
  return {
    easeInEaseOut: callable("easeInEaseOut"),
    linear: callable("linear"),
    spring: callable("spring"),
    setEnabled: typeof api.setEnabled,
    presetKeys: Object.keys((api.Presets ?? {}) as object).sort(),
  };
});

probe("animated-surface", () => {
  const value = new Animated.Value(1);
  const valueXY = new Animated.ValueXY({ x: 0, y: 0 });
  const interpolation = value.interpolate({ inputRange: [0, 1], outputRange: [0, 1] });
  return {
    Animated: publicMembers(Animated),
    Value: publicMembers(value),
    ValueXY: publicMembers(valueXY),
    Interpolation: publicMembers(interpolation),
  };
});

probe("hunt-processcolor-edge", () => ({
  transparent: processColor("transparent") ?? "<<undefined>>",
  invalid: processColor("definitely-not-a-color") ?? "<<undefined>>",
  hsl: processColor("hsl(0, 100%, 50%)") ?? "<<undefined>>",
}));

// A falsy style passed DIRECTLY, not nested in an array. `stylesheet-flatten-falsy`
// above puts its falsy values inside an array, where the recursion's own
// `!= null` guard absorbs the difference: a flatten that wrongly returns `{}` for
// null still assigns nothing into the accumulator, so that probe produces an
// identical value either way. Verified by mutation — changing the top-level return
// from `undefined` to `{}` left the corpus at 78/78. The distinction is real
// (callers branch on it) and is now observed where it is observable.
probe("hunt-stylesheet-flatten-direct-falsy", () => ({
  null: StyleSheet.flatten(null as never) ?? "<<undefined>>",
  undef: StyleSheet.flatten(undefined as never) ?? "<<undefined>>",
  false: StyleSheet.flatten(false as never) ?? "<<undefined>>",
  empty: StyleSheet.flatten({}) ?? "<<undefined>>",
}));

// StyleSheet.compose and flatten with nullish and empty operands, observed RAW. The
// only compose probe, in `stylesheet-helpers`, passes two styles and flattens the
// result, and flatten absorbs the difference: the mock's compose(null, b) returned
// [null, b] where React Native returns b itself (src/private/styles/composeStyles.js),
// and the corpus stayed green. `null` and `undefined` are told apart because callers
// can (compose(null, null) is null, compose(undefined, undefined) is undefined).
const nullish = (value: unknown) =>
  value === undefined ? "<<undefined>>" : value === null ? "<<null>>" : value;
probe("hunt-stylesheet-compose-nullish", () => {
  const a = { color: "red" };
  const b = { fontSize: 12 };
  return {
    nullFirst: nullish(StyleSheet.compose(null, b)),
    undefinedFirst: nullish(StyleSheet.compose(undefined, b)),
    nullSecond: nullish(StyleSheet.compose(a, null)),
    undefinedSecond: nullish(StyleSheet.compose(a, undefined)),
    bothNull: nullish(StyleSheet.compose(null, null)),
    bothUndefined: nullish(StyleSheet.compose(undefined, undefined)),
    nullThenUndefined: nullish(StyleSheet.compose(null, undefined)),
    sameObject: StyleSheet.compose(null, b) === b && StyleSheet.compose(a, null) === a,
    both: StyleSheet.compose(a, b),
  };
});

// flatten of an array always yields an object in React Native, even when nothing in
// it is a style (flattenStyle.js builds the result before walking the array), and a
// non-object, non-array style is no style at all. `hunt-stylesheet-flatten-direct-falsy`
// covers the direct nullish cases; these are the array and primitive ones.
probe("hunt-stylesheet-flatten-empty", () => ({
  emptyArray: nullish(StyleSheet.flatten([])),
  allFalsy: nullish(StyleSheet.flatten([null, undefined, false])),
  nestedEmpty: nullish(StyleSheet.flatten([[], [null]])),
  // Real styles nested at depth, merged in order, beside a string element. A string is
  // no style, so a flatten that tested truthiness instead of `typeof "object"` would
  // spread it into {0: "a", 1: "b"}.
  nestedStyles: nullish(
    StyleSheet.flatten([{ margin: 1 }, [[{ padding: 2 }], [null, { margin: 3 }]], "ab" as never]),
  ),
  stringOnly: nullish(StyleSheet.flatten(["ab" as never])),
  number: nullish(StyleSheet.flatten(1 as never)),
  string: nullish(StyleSheet.flatten("" as never)),
}));

// --- host refs ---
// A host ref has the native methods, and `ref` is never a host prop: React 19 passes it
// as a prop to a host given by its bare name, which then reached toJSON() and snapshots.
// Real React Native's host is its own native component (a View ref's measure() and
// focus() come from it); the mock must agree on both.
probe("host-refs-and-props", async () => {
  const view = React.createRef<View>();
  const text = React.createRef<Text>();
  const input = React.createRef<TextInput>();
  const methods = (ref: React.RefObject<unknown>) =>
    ["measure", "measureInWindow", "focus", "setNativeProps"].map(
      (name) => typeof (ref.current as Record<string, unknown> | null)?.[name],
    );
  await render(
    <View ref={view} testID="root">
      <Text ref={text}>label</Text>
      <TextInput ref={input} placeholder="input" />
      <ScrollView>
        <Pressable onPress={() => {}}>
          <Text>press</Text>
        </Pressable>
      </ScrollView>
      <Image source={{ uri: "file:///x.png" }} />
      <Switch value={false} />
      <TouchableOpacity onPress={() => {}}>
        <Text>touch</Text>
      </TouchableOpacity>
    </View>,
  );
  type Node = { props: Record<string, unknown>; children: (Node | string)[] | null };
  const withRef: number[] = [0];
  const walk = (node: Node | string | null) => {
    if (!node || typeof node === "string") return;
    if (Object.prototype.hasOwnProperty.call(node.props, "ref")) withRef[0] += 1;
    for (const child of node.children ?? []) walk(child);
  };
  walk(screen.toJSON() as Node);
  return {
    view: methods(view),
    text: methods(text),
    input: methods(input),
    hostsWithRef: withRef[0],
  };
});

// --- reanimated ---
// Reanimated's interpolateColor is a plain function it also runs on the JS thread. Under
// the native engine the preset serves reanimated's own; under the mock engine the same
// file, loaded against the mock's React Native.
probe("reanimated-interpolate-color", () => {
  const two = [0, 1];
  const values = [-0.5, 0, 0.25, 0.5, 1, 1.5];
  const ranges: [string, readonly number[], readonly (string | number)[]][] = [
    ["hex", two, ["#ff0000", "#0000ff"]],
    ["short-hex-alpha", two, ["#f008", "#0f0f"]],
    ["rgb-rgba", two, ["rgb(10, 20, 30)", "rgba(200, 100, 50, 0.25)"]],
    ["hsl-hsla", two, ["hsl(120, 100%, 50%)", "hsla(300, 50%, 25%, 0.5)"]],
    ["named", two, ["red", "rebeccapurple"]],
    ["transparent", two, ["transparent", "white"]],
    ["numbers", two, [0xff0000ff, 0x00ff0080]],
    ["three-stops", [0, 50, 100], ["red", "green", "blue"]],
  ];
  const spaces = ["RGB", "HSV", "LAB"] as const;
  const out: Record<string, unknown> = {};
  for (const [label, input, output] of ranges) {
    for (const space of spaces) {
      out[`${label} ${space}`] = values.map((value) =>
        interpolateColor(value * (input.at(-1) as number), input, output as string[], space),
      );
    }
  }
  out["gamma 1"] = interpolateColor(0.5, two, ["red", "blue"], "RGB", { gamma: 1 });
  out["hsv corrected off"] = interpolateColor(0.5, two, ["red", "blue"], "HSV", {
    useCorrectedHSVInterpolation: false,
  });
  return out;
});

// --- Events from the device ---
//
// A native module reports through the one device emitter, and React Native's own APIs
// listen on it. Sending the event there is how a test stands in for the device, and it
// must reach the same listeners under both engines.

/** Runs `body` with `Platform.OS` set, and puts it back. */
async function onPlatform<T>(os: string, body: () => T | Promise<T>): Promise<T> {
  const platform = Platform as { OS: string };
  const original = platform.OS;
  platform.OS = os;
  try {
    return await body();
  } finally {
    platform.OS = original;
  }
}

/** What a call does when it goes wrong: throws at once, rejects later, or neither. */
async function outcome(run: () => unknown): Promise<unknown> {
  let result: unknown;
  const describeError = (error: unknown) => `${(error as Error).name}: ${(error as Error).message}`;
  try {
    result = run();
  } catch (error) {
    return { throws: describeError(error) };
  }
  try {
    return { value: (await result) ?? null };
  } catch (error) {
    return { rejects: describeError(error) };
  }
}

const nativeModule = { addListener: () => {}, removeListeners: () => {} };

probe("native-event-emitter-shares-device-events", () => {
  const calls: string[] = [];
  const counted = {
    addListener: (event: string) => calls.push(`added ${event}`),
    removeListeners: (count: number) => calls.push(`removed ${count}`),
  };
  const first = new NativeEventEmitter(counted);
  const second = new NativeEventEmitter(nativeModule);
  const one = first.addListener("vn-module", (value) => calls.push(`first ${value}`));
  const two = second.addListener("vn-module", (value) => calls.push(`second ${value}`));
  DeviceEventEmitter.emit("vn-module", "from the device");
  first.emit("vn-module", "from an emitter");
  const count = second.listenerCount("vn-module");
  one.remove();
  one.remove();
  DeviceEventEmitter.emit("vn-module", "after one is removed");
  two.remove();
  DeviceEventEmitter.emit("vn-module", "after both are removed");
  return { calls, count };
});

probe("device-event-listener-edges", () => {
  const seen: string[] = [];
  const same = () => seen.push("same");
  const subscriptions = [
    DeviceEventEmitter.addListener("vn-edges", same),
    DeviceEventEmitter.addListener("vn-edges", same),
    DeviceEventEmitter.addListener("vn-edges", () => {
      seen.push("remover");
      last.remove();
    }),
  ];
  const last = DeviceEventEmitter.addListener("vn-edges", () => seen.push("last"));
  DeviceEventEmitter.emit("vn-edges");
  DeviceEventEmitter.emit("vn-edges");
  subscriptions.forEach((subscription) => subscription.remove());
  DeviceEventEmitter.emit("vn-edges");
  return seen;
});

probe("remove-all-listeners-reaches-every-emitter", async () => {
  const heard: string[] = [];
  const emitter = new NativeEventEmitter(nativeModule);
  const apis = { Keyboard, Linking: Linking as unknown as typeof Keyboard, emitter };
  const refused: Record<string, unknown> = {};
  for (const [name, api] of Object.entries(apis)) {
    DeviceEventEmitter.addListener("vn-remove-all", () => heard.push(name));
    (api.removeAllListeners as (event: string) => void)("vn-remove-all");
    DeviceEventEmitter.emit("vn-remove-all", {});
    refused[name] = await outcome(() => (api.removeAllListeners as () => void)());
  }
  return { heard, refused };
});

probe("listener-that-is-not-a-function", async () => {
  const nothing = undefined as unknown as () => void;
  return {
    device: await outcome(() => DeviceEventEmitter.addListener("vn-nothing", nothing)),
    keyboard: await outcome(() => Keyboard.addListener("keyboardDidShow", nothing)),
    linking: await outcome(() => Linking.addEventListener("url", nothing)),
    memory: await outcome(() => AppState.addEventListener("memoryWarning", nothing)),
    accessibility: await outcome(() =>
      AccessibilityInfo.addEventListener("boldTextChanged", nothing),
    ),
  };
});

probe("dimensions-event-in-physical-pixels", () => {
  const before = { window: Dimensions.get("window"), screen: Dimensions.get("screen") };
  const pixels = { width: 1080, height: 1920, scale: 2, fontScale: 1, densityDpi: 320 };
  DeviceEventEmitter.emit("didUpdateDimensions", {
    windowPhysicalPixels: pixels,
    screenPhysicalPixels: pixels,
  });
  const after = Dimensions.get("window");
  Dimensions.set(before);
  return [after.width, after.height, after.scale];
});

probe("app-state-events", () => {
  const seen: unknown[] = [];
  const subscriptions = [
    AppState.addEventListener("change", (state) => seen.push(state, AppState.currentState)),
    AppState.addEventListener("memoryWarning", () => seen.push("memory")),
    AppState.addEventListener("focus", () => seen.push("focus")),
    AppState.addEventListener("blur", () => seen.push("blur")),
  ];
  const send = () => {
    DeviceEventEmitter.emit("appStateDidChange", { app_state: "background" });
    DeviceEventEmitter.emit("appStateDidChange", { app_state: "active" });
    DeviceEventEmitter.emit("memoryWarning");
    DeviceEventEmitter.emit("appStateFocusChange", false);
    DeviceEventEmitter.emit("appStateFocusChange", true);
  };
  send();
  subscriptions.forEach((subscription) => subscription.remove());
  send();
  return seen;
});

probe("app-state-unknown-event", () =>
  outcome(() => AppState.addEventListener("nope" as "change", () => {})),
);

probe("keyboard-events", () => {
  const frame = { screenX: 0, screenY: 500, width: 390, height: 300 };
  const seen: unknown[] = [];
  const shown = Keyboard.addListener("keyboardDidShow", (event) => seen.push(event.endCoordinates));
  Keyboard.addListener("keyboardWillShow", () => seen.push("not reached"));
  Keyboard.removeAllListeners("keyboardWillShow");
  DeviceEventEmitter.emit("keyboardWillShow", { endCoordinates: frame });
  DeviceEventEmitter.emit("keyboardDidShow", { endCoordinates: frame });
  const open = [Keyboard.isVisible(), Keyboard.metrics()];
  DeviceEventEmitter.emit("keyboardDidHide", { endCoordinates: frame });
  const closed = [Keyboard.isVisible(), Keyboard.metrics() ?? null];
  shown.remove();
  DeviceEventEmitter.emit("keyboardDidShow", { endCoordinates: frame });
  DeviceEventEmitter.emit("keyboardDidHide", { endCoordinates: frame });
  return { seen, open, closed };
});

probe("linking-url-event", () => {
  const seen: string[] = [];
  const subscription = Linking.addEventListener("url", ({ url }) => seen.push(url));
  DeviceEventEmitter.emit("url", { url: "app://one" });
  subscription.remove();
  DeviceEventEmitter.emit("url", { url: "app://two" });
  return seen;
});

probe("accessibility-info-events", () => {
  const seen: unknown[] = [];
  const names = ["screenReaderChanged", "reduceMotionChanged", "boldTextChanged"] as const;
  const subscriptions = names.map((name) =>
    AccessibilityInfo.addEventListener(name, (value) => seen.push([name, value])),
  );
  names.forEach((name) => DeviceEventEmitter.emit(name, true));
  subscriptions.forEach((subscription) => subscription.remove());
  names.forEach((name) => DeviceEventEmitter.emit(name, false));
  return seen;
});

probe("accessibility-info-queries", async () => ({
  ios: await outcome(() => AccessibilityInfo.isAccessibilityServiceEnabled()),
  screenReader: await outcome(() => AccessibilityInfo.isScreenReaderEnabled()),
  reduceMotion: await outcome(() => AccessibilityInfo.isReduceMotionEnabled()),
  timeout: await outcome(() => AccessibilityInfo.getRecommendedTimeoutMillis(500)),
}));

// A hook mounted in a component, following what the device reports.
probe("color-scheme-hook-follows-the-device", async () => {
  const Scheme = () => <Text testID="scheme">{String(useColorScheme())}</Text>;
  const shown = () => screen.getByTestId("scheme").props.children;
  const report = (colorScheme: string) =>
    act(() => DeviceEventEmitter.emit("appearanceChanged", { colorScheme }));
  await render(<Scheme />);
  await report("dark");
  const dark = [shown(), Appearance.getColorScheme()];
  await report("light");
  return { dark, light: [shown(), Appearance.getColorScheme()] };
});

probe("color-scheme-unspecified", () => {
  Appearance.setColorScheme("dark");
  const dark = Appearance.getColorScheme();
  Appearance.setColorScheme("unspecified");
  return { dark, unspecified: Appearance.getColorScheme() };
});

probe("window-dimensions-hook", async () => {
  const Width = () => <Text testID="width">{useWindowDimensions().width}</Text>;
  const shown = () => screen.getByTestId("width").props.children;
  const window = Dimensions.get("window");
  const restingScreen = Dimensions.get("screen");
  const widths: unknown[] = [];
  await render(<Width />);
  await act(() => Dimensions.set({ window: { ...window, width: 1000 }, screen: window }));
  widths.push(shown());
  await act(() => Dimensions.set({ window, screen: restingScreen }));
  widths.push(shown() === window.width);
  return widths;
});

// --- Lists ---
//
// FlatList and SectionList are VirtualizedList underneath, in React Native and in the
// mock. Each probe runs on all three where the behaviour is the list's own.

const people = [{ id: "a" }, { id: "b" }, { id: "c" }];
const lists: Record<string, (props?: Record<string, unknown>) => React.ReactElement> = {
  FlatList: (props) => <FlatList testID="list" data={people} renderItem={row} {...props} />,
  SectionList: (props) => (
    <SectionList testID="list" sections={[{ data: people }]} renderItem={row} {...props} />
  ),
  VirtualizedList: (props) => (
    <VirtualizedList
      testID="list"
      data={people}
      getItemCount={(data: unknown[]) => data.length}
      getItem={(data: unknown[], index: number) => data[index]}
      renderItem={row as never}
      {...props}
    />
  ),
};

function row({ item }: { item: { id: string } }) {
  return <Text>{item.id}</Text>;
}

/** Every text on screen, in order. */
function shownText(): string {
  const found: string[] = [];
  const walk = (node: any): void => {
    if (typeof node === "string") found.push(node);
    else if (Array.isArray(node)) node.forEach(walk);
    else node?.children?.forEach(walk);
  };
  walk(screen.toJSON());
  return found.join(" ");
}

/** What rendering `element` shows, or the error it throws. */
async function rendered(element: React.ReactElement): Promise<unknown> {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await render(element);
    return shownText();
  } catch (error) {
    return `${(error as Error).name}: ${(error as Error).message}`;
  } finally {
    errors.mockRestore();
    await cleanup();
  }
}

/** A separator showing the props it was given, in a fixed order. */
function Separator(props: Record<string, any>) {
  const name = (value: any) => value?.id ?? value?.title ?? value;
  const shown = Object.keys(props)
    .sort()
    .filter((key) => props[key] !== undefined)
    .map((key) => `${key}=${name(props[key])}`);
  return <Text>{`<${shown.join(",")}>`}</Text>;
}

for (const [name, list] of Object.entries(lists)) {
  probe(`list-parts-${name}`, async () => {
    const Part = React.memo(({ text = "part" }: { text?: string }) => <Text>{text}</Text>);
    const edges = { ListHeaderComponent: Part, ListFooterComponent: () => <Text>foot</Text> };
    return {
      components: await rendered(list({ ...edges, ItemSeparatorComponent: Part })),
      elements: await rendered(list({ ListHeaderComponent: <Text>head</Text> })),
      empty: await rendered(list({ ...edges, data: [], sections: [], ListEmptyComponent: Part })),
      separators: await rendered(list({ ItemSeparatorComponent: Separator })),
    };
  });

  probe(`list-part-styles-${name}`, async () => {
    await render(
      list({
        ListHeaderComponent: <Text testID="head" />,
        ListHeaderComponentStyle: { padding: 7 },
        ListFooterComponent: <Text testID="foot" />,
        ListFooterComponentStyle: { padding: 8 },
      }),
    );
    const wrapper = (id: string) => StyleSheet.flatten(screen.getByTestId(id).parent?.props.style);
    return [wrapper("head"), wrapper("foot")];
  });

  probe(`list-separators-highlight-${name}`, async () => {
    const shown: string[] = [];
    await render(
      list({
        ItemSeparatorComponent: ({ highlighted, color }: any) => (
          <Text>{`${highlighted ? "on" : "off"}${color ?? ""}`}</Text>
        ),
        renderItem: ({ item, separators }: any) => (
          <Text
            onPress={() => {
              separators.highlight();
              separators.updateProps("trailing", { color: "red" });
            }}
            onLongPress={() => separators.unhighlight()}
          >
            {item.id}
          </Text>
        ),
      }),
    );
    shown.push(shownText());
    await fireEvent.press(screen.getByText("b"));
    shown.push(shownText());
    await fireEvent(screen.getByText("b"), "longPress");
    shown.push(shownText());
    return shown;
  });

  probe(`list-item-component-${name}`, async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const Own = ({ item }: any) => <Text>{`own ${item.id ?? "edge"}`}</Text>;
    try {
      return {
        alone: await rendered(list({ renderItem: undefined, ListItemComponent: Own })),
        both: await rendered(list({ ListItemComponent: Own })),
        neither: await rendered(list({ renderItem: undefined })),
        cells: await rendered(
          list({
            CellRendererComponent: ({ children, index }: any) => (
              <View>
                <Text>{`cell${index}`}</Text>
                {children}
              </View>
            ),
          }),
        ),
      };
    } finally {
      warn.mockRestore();
    }
  });

  // An item's state belongs to its `key`, then its `id`, and only then to its position.
  probe(`list-item-keys-${name}`, async () => {
    let mounted = 0;
    const Counted = ({ id }: { id: string }) => {
      const [order] = React.useState(() => mounted++);
      return <Text>{`${id}${order}`}</Text>;
    };
    const renderItem = ({ item }: any) => <Counted id={item.id} />;
    const view = await render(list({ renderItem }));
    const reversed = [...people].reverse();
    await view.rerender(list({ renderItem, data: reversed, sections: [{ data: reversed }] }));
    return shownText();
  });

  probe(`list-refresh-${name}`, async () => {
    let pulls = 0;
    const onRefresh = () => {
      pulls += 1;
    };
    const pull = async (props: Record<string, unknown>) => {
      const view = await render(list(props));
      const control = screen.getByTestId("list").props.refreshControl;
      await act(() => control?.props.onRefresh());
      await view.unmount();
      return [control?.props.refreshing, pulls];
    };
    return {
      onRefresh: await pull({ refreshing: false, onRefresh }),
      control: await pull({
        refreshControl: <RefreshControl refreshing onRefresh={onRefresh} />,
      }),
      withoutRefreshing: await rendered(list({ onRefresh })),
    };
  });

  probe(`list-end-reached-${name}`, async () => {
    const reached: number[] = [];
    const onEndReached = ({ distanceFromEnd }: { distanceFromEnd: number }) =>
      reached.push(distanceFromEnd);
    await render(list({ onEndReached, onEndReachedThreshold: 0.5 }));
    const view = screen.getByTestId("list");
    const scrollTo = (y: number) =>
      fireEvent.scroll(view, {
        nativeEvent: {
          contentOffset: { x: 0, y },
          contentSize: { width: 100, height: 500 },
          layoutMeasurement: { width: 100, height: 100 },
        },
      });
    await fireEvent(view, "layout", {
      nativeEvent: { layout: { x: 0, y: 0, width: 100, height: 100 } },
    });
    await fireEvent(view, "contentSizeChange", 100, 500);
    const atTop = reached.length;
    await scrollTo(400);
    await scrollTo(400);
    return { atTop, reached };
  });

  probe(`list-host-${name}`, async () => {
    await render(list({ horizontal: true, contentContainerStyle: { padding: 3 } }));
    const { props, type } = screen.getByTestId("list");
    const given = [props.horizontal, props.contentContainerStyle, typeof props.data];
    return { scrolls: type === "RCTScrollView", given };
  });
}

probe("flatlist-columns", async () => {
  const list = lists.FlatList;
  await render(list({ numColumns: 2, columnWrapperStyle: { gap: 3 } }));
  const rows = ["a", "b", "c"].map((id) =>
    StyleSheet.flatten(screen.getByText(id).parent?.props.style),
  );
  await cleanup();
  return {
    rows,
    separators: await rendered(
      list({ numColumns: 2, ItemSeparatorComponent: () => <Text>-</Text> }),
    ),
    horizontal: await rendered(list({ numColumns: 2, horizontal: true })),
    wrapperAlone: await rendered(list({ columnWrapperStyle: {} })),
    ownGetItem: await rendered(list({ getItem: () => 1 })),
    arrayLike: await rendered(list({ data: { length: 2, 0: people[0], 1: people[1] } })),
  };
});

// Items re-render for a new `renderItem` or `extraData`, not because the screen rendered.
probe("flatlist-extra-data", async () => {
  let selected = "x";
  const renderItem = ({ item }: any) => <Text>{item.id + selected}</Text>;
  const list = lists.FlatList;
  const view = await render(list({ renderItem }));
  selected = "y";
  await view.rerender(list({ renderItem }));
  const unchanged = shownText();
  await view.rerender(list({ renderItem, extraData: selected }));
  return { unchanged, withExtraData: shownText() };
});

probe("list-scroll-out-of-range", async () => {
  const list = React.createRef<any>();
  const sections = React.createRef<any>();
  await render(
    <View>
      {lists.FlatList({ ref: list })}
      {lists.SectionList({ ref: sections })}
    </View>,
  );
  return {
    above: await outcome(() => list.current.scrollToIndex({ index: 99 })),
    below: await outcome(() => list.current.scrollToIndex({ index: -1 })),
    section: await outcome(() =>
      sections.current.scrollToLocation({ sectionIndex: 0, itemIndex: 99 }),
    ),
    missing: ["scrollToEnd", "scrollToIndex"].map((name) => typeof sections.current[name]),
  };
});

probe("sectionlist-sections", async () => {
  const list = lists.SectionList;
  const titled = {
    renderSectionHeader: ({ section }: any) => <Text>{`[${section.title}`}</Text>,
    renderSectionFooter: ({ section }: any) => <Text>{`${section.title}]`}</Text>,
    sections: [
      { title: "1", data: people.slice(0, 2) },
      { title: "2", data: people.slice(2) },
    ],
  };
  const own = {
    title: "own",
    data: people,
    renderItem: ({ item }: any) => <Text>{`own-${item.id}`}</Text>,
    ItemSeparatorComponent: () => <Text>own-sep</Text>,
  };
  const ItemSeparatorComponent = () => <Text>-</Text>;
  return {
    plain: await rendered(list(titled)),
    sectionSeparators: await rendered(
      list({ ...titled, SectionSeparatorComponent: Separator, ItemSeparatorComponent }),
    ),
    ownRenderer: await rendered(
      list({ ...titled, ItemSeparatorComponent, sections: [own, titled.sections[1]] }),
    ),
    emptySection: await rendered(
      list({
        ...titled,
        sections: [{ title: "none", data: [] }],
        ListEmptyComponent: () => <Text>empty</Text>,
      }),
    ),
  };
});

// What SectionList wraps, for sections whose data is not an array.
probe("virtualizedsectionlist-sections", async () => {
  const list = React.createRef<any>();
  await render(
    <VirtualizedSectionList
      ref={list}
      testID="list"
      sections={[{ data: new Set(["a", "b"]) as never }, { data: new Set(["c"]) as never }]}
      getItemCount={(data: any) => data.size}
      getItem={(data: any, index: number) => [...data][index]}
      renderItem={({ item, index }: any) => <Text>{item + index}</Text>}
      renderSectionHeader={() => <Text>[</Text>}
      renderSectionFooter={() => <Text>]</Text>}
      ItemSeparatorComponent={() => <Text>-</Text>}
      stickySectionHeadersEnabled
    />,
  );
  const { props } = screen.getByTestId("list");
  return {
    shown: shownText(),
    sticky: props.stickyHeaderIndices,
    leaked: "stickySectionHeadersEnabled" in props,
    listRef: typeof list.current.getListRef().scrollToIndex,
    outOfRange: await outcome(() =>
      list.current.scrollToLocation({ sectionIndex: 1, itemIndex: 99 }),
    ),
  };
});

/** A list's `renderScrollComponent` that keeps the list's `scrollTo` calls in `calls`. */
function recordScrolls(calls: unknown[]) {
  const Recorder = ({ ref, ...props }: any) => {
    React.useImperativeHandle(ref, () => ({ scrollTo: (to: unknown) => calls.push(to) }));
    return <ScrollView {...props} />;
  };
  return (props: object) => <Recorder {...props} />;
}

const twentyEach = (_data: unknown, index: number) => ({ length: 20, offset: 20 * index, index });

/** Tells a list its size (40) and its content's (`length`), as a device would. */
async function measureList(list: any, length: number) {
  await fireEvent(list, "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: 100, height: 40 } },
  });
  await fireEvent(list, "contentSizeChange", 100, length);
}

probe("list-scroll-targets", async () => {
  const calls: unknown[] = [];
  const list = React.createRef<any>();
  const sections = React.createRef<any>();
  const shared = { renderScrollComponent: recordScrolls(calls), getItemLayout: twentyEach };
  await render(
    <View>
      {lists.FlatList({ ...shared, ref: list, ListFooterComponent: <Text testID="footer" /> })}
      {lists.SectionList({ ...shared, ref: sections, sections: [{ data: people }] })}
    </View>,
  );
  list.current.scrollToEnd();
  await fireEvent(screen.getByTestId("footer").parent!, "layout", {
    nativeEvent: { layout: { x: 0, y: 60, width: 100, height: 30 } },
  });
  list.current.scrollToEnd();
  list.current.scrollToIndex({ index: 1.5 });
  list.current.scrollToIndex({ index: 2, viewPosition: 0.5, viewOffset: 3, animated: false });
  list.current.scrollToItem({ item: people[1] });
  sections.current.scrollToLocation({ sectionIndex: 0, itemIndex: 2 });
  sections.current.scrollToLocation({ sectionIndex: 0, itemIndex: 0, viewOffset: 5 });
  return calls;
});

probe("list-initial-scroll-index", async () => {
  const scrolls: unknown[] = [];
  const reached: string[] = [];
  await render(
    lists.FlatList({
      renderScrollComponent: recordScrolls(scrolls),
      getItemLayout: twentyEach,
      initialScrollIndex: 2,
      onStartReached: () => reached.push("start"),
      onEndReached: () => reached.push("end"),
    }),
  );
  const list = screen.getByTestId("list");
  await measureList(list, 60);
  await measureList(list, 60);
  return { scrolls, reached };
});

// A modal is a screen of its own, so a list in one scrolls even when a list opened it.
probe("list-in-modal-in-list", async () => {
  const seen: Record<string, unknown> = {};
  for (const name of ["FlatList", "SectionList"]) {
    const onRefresh = vi.fn();
    const inner = lists[name]({ testID: "inner", onRefresh, refreshing: false });
    await render(
      lists.FlatList({ data: [{ id: "x" }], renderItem: () => <Modal visible>{inner}</Modal> }),
    );
    const list = screen.getByTestId("inner");
    seen[name] = { host: list.type, refreshes: !!list.props.refreshControl };
    await cleanup();
  }
  return seen;
});

probe("list-in-list-scroll-events", async () => {
  const events: string[] = [];
  const named = (list: string) =>
    Object.fromEntries(
      ["onScroll", "onScrollBeginDrag", "onMomentumScrollEnd"].map((name) => [
        name,
        () => events.push(`${list} ${name}`),
      ]),
    );
  const data = [{ id: "x" }];
  await render(
    lists.FlatList({
      ...named("outer"),
      data,
      renderItem: () => (
        <View>
          {lists.FlatList({ ...named("same"), testID: "same" })}
          {lists.FlatList({ ...named("across"), testID: "across", horizontal: true })}
        </View>
      ),
    }),
  );
  const nativeEvent = {
    contentOffset: { x: 0, y: 10 },
    contentSize: { width: 100, height: 60 },
    layoutMeasurement: { width: 100, height: 40 },
  };
  for (const name of ["scrollBeginDrag", "scroll", "momentumScrollEnd"])
    await fireEvent(screen.getByTestId("list"), name, { nativeEvent });
  return events;
});

probe("list-scroll-view-props", async () => {
  const maintainVisibleContentPosition = { minIndexForVisible: 1 };
  const header = { ListHeaderComponent: () => null, maintainVisibleContentPosition };
  await render(lists.FlatList({ ...header, inverted: true }));
  const { props } = screen.getByTestId("list");
  return [
    props.maintainVisibleContentPosition,
    props.scrollEventThrottle,
    props.invertStickyHeaders,
    props.isInvertedVirtualizedList,
  ];
});

probe("list-prop-edges", async () => ({
  windowSize: await rendered(lists.FlatList({ windowSize: 0 })),
  nullKeyExtractor: await rendered(lists.VirtualizedList({ keyExtractor: null })),
  nullSections: String(await rendered(lists.SectionList({ sections: null }))).startsWith("TypeError"),
}));

// --- Components that render other components, or nothing ---

probe("imagebackground-props", async () => {
  const ref = React.createRef<any>();
  const imageRef = React.createRef<any>();
  await render(
    <ImageBackground
      ref={ref}
      imageRef={imageRef}
      testID="image"
      accessibilityLabel="photo"
      source={{ uri: "https://example.com/a.png" }}
      style={{ width: 30, margin: 1 }}
      imageStyle={{ opacity: 0.5 }}
    >
      <Text>caption</Text>
    </ImageBackground>,
  );
  const image = screen.getByTestId("image");
  const { position, width, opacity, margin } = StyleSheet.flatten(image.props.style) as any;
  return {
    text: shownText(),
    label: image.props.accessibilityLabel,
    image: { position, width, opacity, margin },
    view: StyleSheet.flatten(image.parent!.props.style),
    ignoresInvertColors: image.parent!.props.accessibilityIgnoresInvertColors,
    refs: [typeof ref.current.setNativeProps, imageRef.current !== null],
  };
});

probe("statusbar-entries", async () => {
  const shown = await rendered(<StatusBar barStyle="dark-content" testID="bar" />);
  const fields = ({ barStyle, hidden }: any) => ({ barStyle, hidden });
  const first = StatusBar.pushStackEntry({ barStyle: "dark-content" });
  const second = StatusBar.replaceStackEntry(first, {
    hidden: true,
    animated: true,
    showHideTransition: "slide",
  });
  StatusBar.popStackEntry(second);
  return {
    shown,
    first: fields(first),
    second: fields(second),
    keys: Object.keys(first).sort(),
    setters: Object.keys(StatusBar)
      .concat(Object.getOwnPropertyNames(StatusBar))
      .filter((name, index, all) => /^set[A-Z]/.test(name) && all.indexOf(name) === index)
      .sort(),
    height: StatusBar.currentHeight,
  };
});

probe("drawerlayoutandroid-on-ios", async () => {
  const ref = React.createRef<any>();
  const navigationView = vi.fn(() => <Text>menu</Text>);
  await render(
    <DrawerLayoutAndroid
      ref={ref}
      testID="drawer"
      style={{ margin: 1 }}
      renderNavigationView={navigationView}
    >
      <Text testID="screen">screen</Text>
    </DrawerLayoutAndroid>,
  );
  const methods = ["openDrawer", "closeDrawer", "focus", "blur", "measure", "setNativeProps"];
  const thrown = [];
  for (const method of methods) thrown.push(await outcome(() => ref.current[method]({})));
  return {
    text: shownText(),
    byTestId: !!screen.queryByTestId("drawer"),
    style: StyleSheet.flatten(screen.getByTestId("screen").parent!.props.style),
    menus: navigationView.mock.calls.length,
    thrown,
  };
});

probe("inputaccessoryview-renders", async () => {
  await render(
    <InputAccessoryView nativeID="bar" backgroundColor="red" style={{ margin: 1 }}>
      <Text testID="done">Done</Text>
    </InputAccessoryView>,
  );
  const safeArea = screen.getByTestId("done").parent!;
  const { type, props } = safeArea.parent!;
  const seen = {
    type,
    nativeID: props.nativeID,
    backgroundColor: props.backgroundColor,
    style: StyleSheet.flatten(props.style),
    safeArea: StyleSheet.flatten(safeArea.props.style),
  };
  await cleanup();
  await render(<InputAccessoryView nativeID="bar" />);
  return { ...seen, empty: screen.toJSON() };
});

probe("refreshcontrol-host", async () => {
  const onRefresh = vi.fn();
  const props = { tintColor: "red", title: "x", colors: ["red"], enabled: false, onRefresh };
  await render(<RefreshControl testID="refresh" refreshing={false} {...props} />);
  const host = screen.getByTestId("refresh");
  await fireEvent(host, "refresh", "event");
  return {
    type: host.type,
    props: Object.keys(host.props)
      .filter((name) => host.props[name] !== undefined)
      .sort(),
    calls: onRefresh.mock.calls,
  };
});

probe("safeareaview-renders", async () => {
  await render(
    <SafeAreaView testID="safe" style={{ flex: 1 }}>
      <Text>inside</Text>
    </SafeAreaView>,
  );
  return {
    text: shownText(),
    style: StyleSheet.flatten(screen.getByTestId("safe").props.style),
  };
});

probe("animated-lists", async () => {
  const seen: Record<string, unknown> = {};
  const cases: [string, React.ReactElement<any>, string][] = [
    ["FlatList", <Animated.FlatList data={people} renderItem={row} />, "scrollToIndex"],
    [
      "SectionList",
      <Animated.SectionList sections={[{ data: people }]} renderItem={row} />,
      "scrollToLocation",
    ],
    [
      "ScrollView",
      <Animated.ScrollView>
        <Text>body</Text>
      </Animated.ScrollView>,
      "scrollTo",
    ],
  ];
  for (const [name, element, method] of cases) {
    const ref = React.createRef<any>();
    const offsets: number[] = [];
    const style = { opacity: new Animated.Value(0.5) };
    const onScroll = ({ nativeEvent }: any) => offsets.push(nativeEvent.contentOffset.y);
    await render(React.cloneElement(element, { ref, testID: "list", style, onScroll }));
    const list = screen.getByTestId("list");
    await userEvent.setup().scrollTo(list, { y: 0, momentumY: 40 });
    seen[name] = {
      type: list.type,
      text: shownText(),
      opacity: (StyleSheet.flatten(list.props.style) as any).opacity,
      method: typeof ref.current[method],
      lastOffset: offsets.at(-1),
    };
    await cleanup();
  }
  return seen;
});

probe("animated-values-outside-style", async () => {
  const seen: unknown[] = [];
  const value = new Animated.Value(0.5);
  const styleOf = (id: string): any =>
    StyleSheet.flatten(screen.getByTestId(id).parent!.props.style);
  await render(
    <View>
      <Animated.ScrollView contentContainerStyle={{ paddingTop: value }}>
        <Text testID="content" />
      </Animated.ScrollView>
      <Animated.FlatList
        data={people}
        renderItem={row}
        ListHeaderComponent={<Text testID="header" />}
        ListHeaderComponentStyle={{ opacity: value }}
      />
    </View>,
  );
  const look = () => seen.push([styleOf("content").paddingTop, styleOf("header").opacity]);
  look();
  await act(() => value.setValue(0.9));
  look();
  return seen;
});

probe("animated-nested-styles", async () => {
  const value = new Animated.Value(1);
  const styles: any[] = [
    [{}, [{}, { transform: [{ scale: value }] }]],
    [[[[{ opacity: value }]]]],
    { shadowOffset: { width: value, height: 2 } },
  ];
  await render(
    <View>
      {styles.map((style, index) => (
        <Animated.View key={index} testID={`view ${index}`} style={style} />
      ))}
    </View>,
  );
  const look = () =>
    styles.map((_, index) => StyleSheet.flatten(screen.getByTestId(`view ${index}`).props.style));
  const before = look();
  await act(() => value.setValue(9));
  return { before, after: look() };
});

probe("inputaccessoryview-width", async () => {
  const window = Dimensions.get("window");
  const screenSize = Dimensions.get("screen");
  await render(
    <InputAccessoryView>
      <Text testID="done" />
    </InputAccessoryView>,
  );
  const width = () =>
    (StyleSheet.flatten(screen.getByTestId("done").parent!.props.style) as any).width;
  const before = width() === window.width;
  await act(() => Dimensions.set({ window: { ...window, width: 800 }, screen: screenSize }));
  const after = width();
  await act(() => Dimensions.set({ window, screen: screenSize }));
  return { before, after };
});

probe("scrollview-content", async () => {
  const sizes: number[][] = [];
  await render(
    <ScrollView
      contentContainerStyle={{ padding: 4 }}
      onContentSizeChange={(...size) => sizes.push(size)}
    >
      <Text testID="child" />
    </ScrollView>,
  );
  const content = screen.getByTestId("child").parent!;
  await fireEvent(content, "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: 5, height: 6 } },
  });
  const style = StyleSheet.flatten(content.props.style);
  await cleanup();
  return {
    style,
    sizes,
    childLayout: await rendered(<ScrollView style={{ alignItems: "center" }} />),
  };
});

// --- Calls React Native refuses ---
//
// Each of these fails on a device, so a mock that accepts one hides the bug.

probe("linking-arguments", async () => ({
  open: await outcome(() => Linking.openURL("https://example.com")),
  openEmpty: await outcome(() => Linking.openURL("")),
  openNumber: await outcome(() => Linking.openURL(5 as unknown as string)),
  canOpenEmpty: await outcome(() => Linking.canOpenURL("")),
  initial: await outcome(() => Linking.getInitialURL()),
  intentOnIOS: await outcome(() => Linking.sendIntent("action")),
}));

probe("share-arguments", async () => {
  const share = Share.share as (...args: unknown[]) => unknown;
  const refused = async () => ({
    nothing: await outcome(() => share()),
    empty: await outcome(() => share({})),
  });
  return {
    ios: await onPlatform("ios", refused),
    android: await onPlatform("android", refused),
    actions: [Share.sharedAction, Share.dismissedAction],
  };
});

probe("action-sheet-arguments", async () => {
  const show = ActionSheetIOS.showActionSheetWithOptions as (...args: unknown[]) => unknown;
  const share = ActionSheetIOS.showShareActionSheetWithOptions as (...args: unknown[]) => unknown;
  return {
    noOptions: await outcome(() => show(undefined, () => {})),
    noCallback: await outcome(() => show({ options: ["a"] })),
    shareNoOptions: await outcome(() =>
      share(
        null,
        () => {},
        () => {},
      ),
    ),
    dismiss: typeof ActionSheetIOS.dismissActionSheet,
  };
});

probe("vibration-arguments", async () => {
  const both = async () => ({
    duration: await outcome(() => Vibration.vibrate(10)),
    pattern: await outcome(() => Vibration.vibrate([0, 1])),
    // iOS ignores every call while a pattern runs, so this comes before the invalid one.
    cancel: await outcome(() => Vibration.cancel()),
    invalid: await outcome(() => Vibration.vibrate("long" as unknown as number)),
  });
  return { ios: await onPlatform("ios", both), android: await onPlatform("android", both) };
});

probe("permissions-off-android", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const { CAMERA } = PermissionsAndroid.PERMISSIONS;
    return {
      check: await outcome(() => PermissionsAndroid.check(CAMERA)),
      request: await outcome(() => PermissionsAndroid.request(CAMERA)),
      multiple: await outcome(() => PermissionsAndroid.requestMultiple([CAMERA])),
      deprecatedCheck: await outcome(() => PermissionsAndroid.checkPermission(CAMERA)),
      deprecatedRequest: await outcome(() => PermissionsAndroid.requestPermission(CAMERA)),
      warnings: warn.mock.calls,
      results: PermissionsAndroid.RESULTS,
    };
  } finally {
    warn.mockRestore();
  }
});

// Back presses are Android's, and React Native loads a different BackHandler there, so
// under Node only the iOS one can be compared: it registers nothing and never fails.
probe("back-handler-on-ios", () => {
  let presses = 0;
  const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
    presses += 1;
    return true;
  });
  DeviceEventEmitter.emit("hardwareBackPress");
  subscription.remove();
  return { presses, exit: BackHandler.exitApp() ?? null };
});

probe("toast-off-android", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    ToastAndroid.show("message", ToastAndroid.SHORT);
    ToastAndroid.showWithGravity("message", ToastAndroid.SHORT, ToastAndroid.TOP);
    return warn.mock.calls;
  } finally {
    warn.mockRestore();
  }
});

// The RESTING values of AppState.currentState and Appearance.getColorScheme() are
// deliberately NOT probed; how each moves when the device reports a change is. Both were found unobserved by mutation (flipping the mock's values left the
// corpus green), but neither is a cross-engine invariant: they only have a value
// because a device exists, which is the Dimensions/PixelRatio case in
// known-differences.json. See that file, and mocks/apis for the mock-side pins.

afterAll(() => {
  const out = process.env.CROSSCHECK_OUT;
  if (out) fs.writeFileSync(out, JSON.stringify(results, null, 2));
  // Keep the file green as a normal suite too: every probe must have produced a value.
  expect(Object.keys(results).length).toBeGreaterThan(0);
});
