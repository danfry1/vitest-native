// The bottom-sheet preset's lists follow the React Native the project has installed.
import React from "react";
import { render, screen } from "@testing-library/react-native";
import { expect, it, vi } from "vitest";

it.each([
  ["0.86.0", "RCTRefreshControl", 10],
  ["0.89.1", "PullToRefreshView", 20],
])("under React Native %s: %s, and the second item at %i", async (version, refreshHost, y) => {
  // The setup file has loaded the preset already, with the version installed here.
  vi.resetModules();
  vi.doMock("../src/context.mjs", async (original) => {
    const context = await original<typeof import("../src/context.mjs")>();
    const projectContext = () => ({ ...context.projectContext(), reactNativeVersion: version });
    return { ...context, projectContext };
  });
  const { bottomSheet } = await import("../src/presets/bottom-sheet.js");
  const { BottomSheetSectionList } = bottomSheet().modules["@gorhom/bottom-sheet"].factory({
    React,
  }) as any;
  const list = React.createRef<any>();
  await render(
    <BottomSheetSectionList
      ref={list}
      testID="list"
      sections={[{ data: ["a", "b"] }]}
      renderItem={() => null}
      getItemLayout={(_data: unknown, index: number) => ({ length: 10, offset: 10 * index, index })}
      stickySectionHeadersEnabled={false}
      onRefresh={() => {}}
      refreshing={false}
    />,
  );
  expect((screen.getByTestId("list").children[0] as any).type).toBe(refreshHost);
  list.current.scrollToLocation({ sectionIndex: 0, itemIndex: 1 });
  expect(list.current.getScrollResponder().scrollTo).toHaveBeenCalledWith({
    animated: undefined,
    y,
  });
});
