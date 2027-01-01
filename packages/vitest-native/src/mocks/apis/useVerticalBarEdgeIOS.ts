import React from "react";

/**
 * React Native's own hook (0.89), over the mock's StatusBar: the edge is read once and
 * again on each `verticalBarEdgeDidChange` event, which a test sends through
 * `DeviceEventEmitter`.
 */
export function createUseVerticalBarEdgeIOSMock(getMock: () => any) {
  let edge: "leading" | "trailing" | null | undefined;
  const read = () => (edge = getMock().StatusBar.getVerticalBarEdgeIOS() ?? null);
  const subscribe = (onStoreChange: () => void) => {
    const { DeviceEventEmitter, Platform } = getMock();
    if (Platform.OS !== "ios") return () => {};
    read();
    const subscription = DeviceEventEmitter.addListener("verticalBarEdgeDidChange", () => {
      read();
      onStoreChange();
    });
    return () => subscription.remove();
  };
  const getSnapshot = () => (edge === undefined ? read() : edge);
  return () => React.useSyncExternalStore(subscribe, getSnapshot);
}
