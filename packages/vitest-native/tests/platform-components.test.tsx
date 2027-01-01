// Components that differ by platform. The cross-check runs real React Native on iOS only, so
// what is Android's here follows React Native's source (DrawerLayoutAndroid.android.js,
// RefreshControl.js, InputAccessoryView.js, StatusBar.js).
import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  Animated,
  DrawerLayoutAndroid,
  InputAccessoryView,
  RefreshControl,
  ScrollView,
  StatusBar,
  Text,
} from "react-native";
import { resetAllMocks, setPlatform } from "../src/helpers.js";
import { buildReactNativeMock } from "../src/mocks/registry.js";

afterEach(() => resetAllMocks());

describe("on Android", () => {
  beforeEach(() => setPlatform("android"));

  it("DrawerLayoutAndroid renders its drawer, which takes touches once open", async () => {
    const calls: unknown[] = [];
    const drawer = React.createRef<any>();
    await render(
      <DrawerLayoutAndroid
        ref={drawer}
        testID="drawer"
        drawerWidth={200}
        statusBarBackgroundColor="red"
        renderNavigationView={() => <Text testID="menu">menu</Text>}
        onDrawerOpen={() => calls.push("open")}
        onDrawerClose={() => calls.push("close")}
        onDrawerStateChanged={(state) => calls.push(state)}
      >
        <Text>screen</Text>
      </DrawerLayoutAndroid>,
    );
    // The drawer's host holds the screen, then the navigation view.
    const touches = () => (screen.toJSON() as any).children[1].props.pointerEvents;
    const host = screen.getByTestId("drawer");
    expect(host.type).toBe("AndroidDrawerLayout");
    expect(touches()).toBe("none");

    drawer.current.openDrawer();
    expect(drawer.current.openDrawer).toHaveBeenCalledOnce();
    await fireEvent(host, "drawerOpen");
    expect(touches()).toBe("auto");
    await fireEvent(host, "drawerStateChanged", { nativeEvent: { drawerState: 2 } });
    await fireEvent(host, "drawerClose");
    expect(touches()).toBe("none");
    expect(calls).toEqual(["open", "Settling", "close"]);
  });

  it("InputAccessoryView renders nothing, and warns", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await render(
      <InputAccessoryView>
        <Text>Done</Text>
      </InputAccessoryView>,
    );
    expect(screen.toJSON()).toBeNull();
    expect(warn).toHaveBeenCalledWith("<InputAccessoryView> is only supported on iOS.");
    warn.mockRestore();
  });

  it("StatusBar has a height, which a test can set", () => {
    expect(StatusBar.currentHeight).toBe(44);
    const own = buildReactNativeMock("android").StatusBar;
    own.currentHeight = 24;
    expect(own.currentHeight).toBe(24);
  });
});

it.each([
  ["ios", "PullToRefreshView", { tintColor: "red", title: "x" }],
  ["android", "AndroidSwipeRefreshLayout", { colors: ["red"], enabled: false }],
] as const)("RefreshControl on %s is a %s with its own props", async (os, type, own) => {
  setPlatform(os);
  const props = { tintColor: "red", title: "x", colors: ["red"], enabled: false };
  await render(<RefreshControl testID="refresh" refreshing={false} {...props} />);
  const host = screen.getByTestId("refresh");
  expect(host.type).toBe(type);
  expect(host.props).toEqual({
    testID: "refresh",
    refreshing: false,
    onRefresh: expect.any(Function),
    ...own,
  });
});

it.each([
  ["0.86.0", true, "RCTRefreshControl"],
  ["0.87.0", false, "RCTRefreshControl"],
  ["0.88.0", false, "PullToRefreshView"],
])("under React Native %s: Android status bar colors %s, %s", async (version, colors, host) => {
  const mock = buildReactNativeMock("ios", version);
  const entry = mock.StatusBar.pushStackEntry({ backgroundColor: "red" });
  expect("backgroundColor" in entry).toBe(colors);
  expect("setBackgroundColor" in mock.StatusBar).toBe(colors);
  await render(<mock.RefreshControl testID="refresh" refreshing={false} />);
  expect(screen.getByTestId("refresh").type).toBe(host);
});

it("a StatusBar keeps an entry while it is mounted", async () => {
  const { rerender, unmount } = await render(<StatusBar hidden />);
  expect(StatusBar.pushStackEntry).toHaveBeenCalledOnce();
  await rerender(<StatusBar hidden={false} />);
  const [[pushed]] = vi.mocked(StatusBar.replaceStackEntry).mock.calls;
  expect(pushed).toMatchObject({ hidden: { value: true } });
  await unmount();
  const [[popped]] = vi.mocked(StatusBar.popStackEntry).mock.calls;
  expect(popped).toMatchObject({ hidden: { value: false } });
});

it.each([
  ["ios", "RCTScrollView", undefined, { margin: 1, padding: 2 }],
  ["android", "AndroidSwipeRefreshLayout", { margin: 1 }, { padding: 2 }],
] as const)("a refresh control on %s: the outer host is %s", async (os, outer, around, inner) => {
  setPlatform(os);
  await render(
    <ScrollView
      testID="scroll"
      style={{ margin: 1, padding: 2 }}
      refreshControl={<RefreshControl testID="refresh" refreshing={false} />}
    >
      <Text>body</Text>
    </ScrollView>,
  );
  expect((screen.toJSON() as any).type).toBe(outer);
  expect(screen.getByTestId("refresh").props.style).toEqual(around);
  expect(screen.getByTestId("scroll").props.style).toEqual(inner);
  expect(screen.getByText("body")).toBeTruthy();
});

it.each(["FlatList", "SectionList"])(
  "Android's refresh control is around an Animated.%s, whose ref still scrolls",
  async (name) => {
    setPlatform("android");
    const List = (Animated as any)[name];
    const list = React.createRef<any>();
    const onRefresh = vi.fn();
    const content = { data: [1], sections: [{ data: [1] }], renderItem: () => <Text>row</Text> };
    await render(<List ref={list} testID="list" {...{ ...content, onRefresh }} refreshing />);
    const host = screen.getByTestId("list");
    expect([host.type, host.parent!.type]).toEqual(["RCTScrollView", "AndroidSwipeRefreshLayout"]);
    await fireEvent(host.parent!, "refresh");
    expect(onRefresh).toHaveBeenCalledOnce();
    expect(list.current.getScrollResponder().scrollTo).toBeTypeOf("function");
  },
);

it("an animated list keeps its value's style, its ref and its items", async () => {
  const opacity = new Animated.Value(0.5);
  const list = React.createRef<any>();
  await render(
    <Animated.FlatList
      ref={list}
      testID="list"
      style={{ opacity }}
      data={["a"]}
      renderItem={({ item }) => <Text>{item}</Text>}
    />,
  );
  expect(screen.getByText("a")).toBeTruthy();
  expect(screen.getByTestId("list").props.style).toEqual({ opacity: 0.5 });
  expect(list.current.scrollToIndex).toBeTypeOf("function");
});
