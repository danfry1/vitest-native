import { createFlatListMock } from "./components/FlatList.js";
import { createRefreshControlMock } from "./components/RefreshControl.js";
import { createScrollViewMock } from "./components/ScrollView.js";
import {
  createSectionListMock,
  createVirtualizedSectionListMock,
} from "./components/SectionList.js";
import { createVirtualizedListMock } from "./components/VirtualizedList.js";

/** Whether the installed React Native is `minor` (of 0.x) or later; unknown counts as newest. */
export function isReactNative(minor: number, version?: string): boolean {
  const [, major, installed] = /^(\d+)\.(\d+)\./.exec(version ?? "") ?? [];
  return major !== "0" || Number(installed) >= minor;
}

/**
 * The scrolling components, built on each other as React Native's are and as its `version`
 * has them. React Native's mock and a preset with lists of its own both take them from here.
 */
export function createScrollingMocks(
  React: typeof import("react"),
  getOS: () => string,
  version?: string,
) {
  const ScrollView = createScrollViewMock(React, getOS);
  const RefreshControl = createRefreshControlMock(
    React,
    getOS,
    isReactNative(88, version) ? "PullToRefreshView" : "RCTRefreshControl",
  );
  const VirtualizedList = createVirtualizedListMock(React, { ScrollView, RefreshControl, getOS });
  const VirtualizedSectionList = createVirtualizedSectionListMock(
    React,
    VirtualizedList,
    !isReactNative(89, version),
  );
  return {
    ScrollView,
    RefreshControl,
    VirtualizedList,
    VirtualizedSectionList,
    FlatList: createFlatListMock(React, VirtualizedList),
    SectionList: createSectionListMock(React, VirtualizedSectionList, getOS),
  };
}
