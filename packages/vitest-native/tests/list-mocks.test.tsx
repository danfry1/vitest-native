// What the cross-check cannot compare about the list mocks: what they render beyond React
// Native's first ten items, and what reaches the scroll view underneath.
import React from "react";
import { act, fireEvent, render, screen, userEvent } from "@testing-library/react-native";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FlatList, ScrollView, SectionList, StyleSheet, Text, View } from "react-native";
import { resetAllMocks, setPlatform } from "../src/helpers.js";
import { buildReactNativeMock } from "../src/mocks/registry.js";

const items = Array.from({ length: 30 }, (_, id) => ({ id: `item ${id}` }));
const renderItem = ({ item }: any) => <Text testID="row">{item.id}</Text>;
const ref = () => React.createRef<any>();

afterEach(() => resetAllMocks());

it("renders every item", async () => {
  await render(
    <View>
      <FlatList data={items} renderItem={renderItem} initialNumToRender={3} />
      <SectionList sections={[{ data: items }]} renderItem={renderItem} />
    </View>,
  );
  expect(screen.getAllByTestId("row")).toHaveLength(60);
});

it("scrolls with userEvent, and loads more at the end", async () => {
  const onEndReached = vi.fn();
  await render(
    <FlatList testID="list" data={items} renderItem={renderItem} onEndReached={onEndReached} />,
  );
  // With momentum, since RNTL 13 sends no `scroll` event for the last step of a drag.
  await userEvent.setup().scrollTo(screen.getByTestId("list"), {
    y: 200,
    momentumY: 400,
    contentSize: { width: 100, height: 500 },
    layoutMeasurement: { width: 100, height: 100 },
  });
  expect(onEndReached).toHaveBeenCalledExactlyOnceWith({ distanceFromEnd: expect.closeTo(0, 0) });
});

it("calls onStartReached again only after leaving the start", async () => {
  const onStartReached = vi.fn();
  await render(
    <FlatList testID="list" data={items} renderItem={renderItem} onStartReached={onStartReached} />,
  );
  const list = screen.getByTestId("list");
  const scrollTo = (y: number) =>
    fireEvent.scroll(list, {
      nativeEvent: {
        contentOffset: { x: 0, y },
        contentSize: { width: 100, height: 500 },
        layoutMeasurement: { width: 100, height: 100 },
      },
    });
  await fireEvent(list, "contentSizeChange", 100, 500);
  await scrollTo(0);
  await scrollTo(1);
  expect(onStartReached).toHaveBeenCalledTimes(1);
  await scrollTo(200);
  await scrollTo(0);
  expect(onStartReached).toHaveBeenCalledTimes(2);
});

it("holds back onStartReached until a list with initialScrollIndex has scrolled", async () => {
  const onStartReached = vi.fn();
  await render(
    <FlatList
      {...{ testID: "list", data: items, renderItem, onStartReached }}
      initialScrollIndex={2}
      getItemLayout={(_data, index) => ({ length: 20, offset: 20 * index, index })}
    />,
  );
  const list = screen.getByTestId("list");
  const layout = { x: 0, y: 0, width: 100, height: 40 };
  await fireEvent(list, "layout", { nativeEvent: { layout } });
  await fireEvent(list, "contentSizeChange", 100, 600);
  expect(onStartReached).not.toHaveBeenCalled();
  await fireEvent.scroll(list, { nativeEvent: { contentOffset: { x: 0, y: 0 } } });
  expect(onStartReached).toHaveBeenCalledOnce();
});

it("accepts a scroll event without measurements", async () => {
  const onScroll = vi.fn();
  await render(<FlatList testID="list" data={items} renderItem={renderItem} onScroll={onScroll} />);
  await fireEvent.scroll(screen.getByTestId("list"), { nativeEvent: {} });
  await fireEvent.scroll(screen.getByTestId("list"));
  expect(onScroll).toHaveBeenCalledTimes(2);
});

describe("a list ref", () => {
  it("scrolls the view underneath, where getItemLayout puts the item", async () => {
    const list = ref();
    const getItemLayout = (_data: unknown, index: number) => ({
      length: 20,
      offset: 20 * index,
      index,
    });
    await render(
      <FlatList ref={list} data={items} renderItem={renderItem} getItemLayout={getItemLayout} />,
    );
    const { scrollTo } = list.current.getNativeScrollRef();
    list.current.scrollToIndex({ index: 3, animated: false });
    list.current.scrollToItem({ item: items[4] });
    expect(scrollTo.mock.calls).toEqual([
      [{ animated: false, y: 60 }],
      [{ animated: undefined, y: 80 }],
    ]);
  });

  it.each([
    ["clear of a sticky header", true, 100],
    ["at the top without one", false, 120],
  ])("scrolls a section's item %s", async (_name, stickySectionHeadersEnabled, y) => {
    const list = ref();
    await render(
      <SectionList
        ref={list}
        sections={[{ data: items.slice(0, 2) }, { data: items.slice(2) }]}
        renderItem={renderItem}
        stickySectionHeadersEnabled={stickySectionHeadersEnabled}
        getItemLayout={(_data, index) => ({ length: 20, offset: 20 * index, index })}
      />,
    );
    list.current.scrollToLocation({ sectionIndex: 1, itemIndex: 1 });
    expect(list.current.getScrollResponder().scrollTo).toHaveBeenCalledWith({
      animated: undefined,
      y,
    });
  });

  it.each([
    ["0.88.0", [3, 4]],
    ["0.89.0", [4, 5]],
  ])("counts a section's items as React Native %s does", async (version, indexes) => {
    const mock = buildReactNativeMock("ios", version);
    const list = ref();
    const sections = [{ data: ["a"] }, { data: ["b", "c"] }];
    const getItemLayout = (_data: unknown, index: number) => ({ length: 1, offset: index, index });
    await render(
      <mock.SectionList
        {...{ ref: list, sections, getItemLayout, renderItem: () => null }}
        stickySectionHeadersEnabled={false}
      />,
    );
    for (const itemIndex of [0, 1]) list.current.scrollToLocation({ sectionIndex: 1, itemIndex });
    const { calls } = list.current.getScrollResponder().scrollTo.mock;
    expect(calls.map(([{ y }]: any) => y)).toEqual(indexes);
  });

  it("stays the same, and keeps its calls, when the list re-renders", async () => {
    const list = ref();
    const view = (title: string) => (
      <ScrollView ref={list}>
        <Text>{title}</Text>
      </ScrollView>
    );
    const { rerender } = await render(view("one"));
    const first = list.current;
    first.scrollTo({ y: 1 });
    await rerender(view("two"));
    expect(list.current).toBe(first);
    expect(list.current.scrollTo).toHaveBeenCalledOnce();
  });
});

it.each([
  ["the same direction as a plain view", false, "View"],
  ["the other direction as a scroll view", true, "RCTScrollView"],
])("renders a list inside one of %s", async (_name, horizontal, type) => {
  const inner = () => (
    <FlatList testID="inner" data={[1]} renderItem={() => null} horizontal={horizontal} />
  );
  await render(<FlatList data={[1]} renderItem={inner} />);
  expect(screen.getByTestId("inner").type).toBe(type);
});

it("passes its scroll events on for as long as both lists scroll one way", async () => {
  const onScroll = vi.fn();
  const inner = { testID: "inner", data: [1], renderItem: () => null, onScroll };
  const nested = (horizontal: boolean) => (
    <FlatList
      testID="list"
      data={[1]}
      renderItem={() => <FlatList {...inner} horizontal={horizontal} />}
    />
  );
  const scrolled = async () => {
    onScroll.mockClear();
    await fireEvent.scroll(screen.getByTestId("list"), { nativeEvent: {} });
    return onScroll.mock.calls.length;
  };
  const { rerender } = await render(nested(false));
  expect(await scrolled()).toBe(1);
  await rerender(nested(true));
  expect(await scrolled()).toBe(0);
  await rerender(nested(false));
  expect(await scrolled()).toBe(1);
});

it.each([
  ["ios", { transform: [{ scaleY: -1 }] }],
  ["android", { transform: [{ scale: -1 }] }],
] as const)("flips an inverted list on %s", async (os, flipped) => {
  setPlatform(os);
  await render(<FlatList testID="list" data={[1]} renderItem={() => null} inverted />);
  expect(StyleSheet.flatten(screen.getByTestId("list").props.style)).toEqual(flipped);
});

it("re-renders items in strictMode only for what renders them", async () => {
  const counted = vi.fn(() => null);
  const data = [{ id: "a" }];
  const view = (props: object) => (
    <FlatList data={data} renderItem={counted} strictMode {...props} />
  );
  const { rerender } = await render(view({}));
  await rerender(view({ style: { margin: 1 } }));
  expect(counted).toHaveBeenCalledTimes(1);
  await rerender(view({ extraData: 1 }));
  expect(counted).toHaveBeenCalledTimes(2);
});

it("refuses a new numColumns without a new key", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { rerender } = await render(<FlatList data={items} renderItem={renderItem} />);
  await expect(async () =>
    act(() => rerender(<FlatList data={items} renderItem={renderItem} numColumns={2} />)),
  ).rejects.toThrow("Changing numColumns on the fly is not supported");
  vi.mocked(console.error).mockRestore();
});
